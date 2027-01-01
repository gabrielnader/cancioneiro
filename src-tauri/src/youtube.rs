//! V17 — "Trazer música da internet": procurar no YouTube, ouvir e trazer para
//! a biblioteca, sem abrir o YouTube nem copiar endereço.
//!
//! Decisão do dono do produto (01/01/2027), que aprovou as duas exceções: a
//! rede só neste ponto, a pedido da pessoa; e **criar um arquivo na pasta das
//! músicas** — sempre um arquivo NOVO, nunca por cima de outro, e só dentro de
//! uma pasta que já está no app.
//!
//! Dois programas de fora fazem o trabalho:
//! - o **yt-dlp**, sempre na versão mais nova. O YouTube muda e quebra as
//!   versões antigas a cada poucas semanas; por isso ele NÃO tem soma fixa no
//!   código, como os outros acessórios: a soma vem do lançamento oficial, uma
//!   vez por dia, e quando algo falha confere-se de novo na hora;
//! - um motor de JavaScript pequeno (quickjs-ng), de soma fixa, que o yt-dlp
//!   usa para resolver a conta que o YouTube pede.
//!
//! Sem ffmpeg: baixa-se o M4A, e quem faz o MP3 é o `conversao.rs`.

use crate::acessorios::{self, Acessorio, Corpo};
use crate::db::{self, Song};
use crate::error::{AppError, Result};
use crate::{conversao, indexer, processo};
use lofty::config::{ParseOptions, WriteOptions};
use lofty::file::AudioFile;
use lofty::id3::v2::{ExtendedTextFrame, Frame, Id3v2Tag};
use lofty::tag::{Accessor, TagExt};
use lofty::TextEncoding;
use rusqlite::Connection;
use serde::Serialize;
use std::io::{BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const LANCAMENTO: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/";
/// Uma conferência por dia, como no servidor do yt-convert.
const VALIDADE: u64 = 24 * 60 * 60;
/// Sem dar sinal de vida por este tempo, o programa é encerrado.
const SILENCIO_MAXIMO: Duration = Duration::from_secs(120);
/// O que a tela anuncia antes do primeiro download.
pub const MEGAS: u64 = 40;

/// Só os endereços destes dois programas (a trava do fetcher).
pub fn destino_permitido(url: &str) -> bool {
    url.starts_with(LANCAMENTO) || url.starts_with(acessorios::URL_BASE)
}

const MOTORES: &[Acessorio] = &[
    Acessorio {
        nome: "motor-js",
        plataforma: "windows-x86_64",
        arquivo: "qjs-windows-x86_64.exe",
        sha256: "b1315b129faab4fd7fa466946289f33446917476e86cbb5ad523124318e6628c",
        tamanho_bytes: 1_979_896,
        executavel: true,
    },
    Acessorio {
        nome: "motor-js",
        plataforma: "linux-x86_64",
        arquivo: "qjs-linux-x86_64",
        sha256: "a3ccc5e977de30b9441a9100fa07479f2e307330d9df6cd62dec0ea7e14393cb",
        tamanho_bytes: 2_813_896,
        executavel: true,
    },
    // Construído por nós: o oficial exige o macOS 26
    Acessorio {
        nome: "motor-js",
        plataforma: "macos",
        arquivo: "qjs-macos12-universal",
        sha256: "7f94e5daff95163766899d66cd7c59908b64131c9120302fb6c2e75308207eb9",
        tamanho_bytes: 2_440_208,
        executavel: true,
    },
];

/// O motor e o nome do yt-dlp desta máquina; `None` onde não há.
fn desta_maquina() -> Option<(&'static Acessorio, &'static str)> {
    let (plataforma, ytdlp) = if cfg!(all(windows, target_arch = "x86_64")) {
        ("windows-x86_64", "yt-dlp.exe")
    } else if cfg!(target_os = "macos") {
        ("macos", "yt-dlp_macos")
    } else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        ("linux-x86_64", "yt-dlp_linux")
    } else {
        return None;
    };
    MOTORES.iter().find(|m| m.plataforma == plataforma).map(|m| (m, ytdlp))
}

// ---------------------------------------------------------------------------
// Erros, na língua de quem lê
// ---------------------------------------------------------------------------

pub const ERRO_SEM_INTERNET: &str = "sem internet, ou a internet está muito lenta. Confira a conexão e tente de novo";
pub const ERRO_ROBO: &str =
    "o YouTube pediu para confirmar que não é um robô. Costuma passar sozinho: espere alguns minutos e tente de novo";
pub const ERRO_INDISPONIVEL: &str = "este vídeo não está disponível. Escolha outro da lista";
pub const ERRO_NAO_ABRE: &str = "o programa que busca no YouTube não conseguiu abrir neste computador";
const ERRO_MUDOU: &str =
    "o YouTube mudou alguma coisa e o programa ainda não acompanhou. Costuma ser consertado em alguns dias";

/// A frase para o que o yt-dlp reclamou. O detalhe cru vai junto só quando a
/// causa não é conhecida: é o que permite descobrir o problema de longe.
pub fn traduzir_erro(stderr: &str) -> String {
    let tem = |ps: &[&str]| {
        let s = stderr.to_lowercase();
        ps.iter().any(|p| s.contains(p))
    };
    if tem(&["not a bot", "http error 429"]) {
        return ERRO_ROBO.into();
    }
    if tem(&["video unavailable", "private video", "not available in your country", "been removed", "confirm your age", "members-only", "live event"]) {
        return ERRO_INDISPONIVEL.into();
    }
    if tem(&["getaddrinfo", "name resolution", "name or service", "nodename nor servname", "timed out", "unable to connect", "network is unreachable", "connection refused", "connection reset", "failed to resolve"]) {
        return ERRO_SEM_INTERNET.into();
    }
    let detalhe = stderr
        .lines()
        .rev()
        .find_map(|l| l.trim().strip_prefix("ERROR:"))
        .map(|l| l.split("; please report").next().unwrap_or(l).trim().chars().take(140).collect::<String>())
        .filter(|l| !l.is_empty());
    match detalhe {
        Some(d) => format!("{ERRO_MUDOU} (detalhe: {d})"),
        None => ERRO_MUDOU.into(),
    }
}

// ---------------------------------------------------------------------------
// Os programas
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct Programas {
    pub ytdlp: PathBuf,
    pub motor: PathBuf,
}

/// Esta máquina tem como usar? E já está tudo baixado?
pub fn situacao(cache: &Path) -> (bool, bool) {
    match desta_maquina() {
        None => (false, false),
        Some((motor, nome)) => (
            true,
            acessorios::estado(motor, cache) == acessorios::Estado::Pronto && cache.join(nome).is_file(),
        ),
    }
}

/// A soma de `arquivo` num SHA2-256SUMS ("<soma>  <arquivo>" por linha).
pub fn soma_publicada(lista: &str, arquivo: &str) -> Option<String> {
    lista.lines().find_map(|l| {
        let mut p = l.split_whitespace();
        let (soma, nome) = (p.next()?, p.next()?);
        (nome.trim_start_matches('*') == arquivo && soma.len() == 64 && soma.bytes().all(|b| b.is_ascii_hexdigit()))
            .then(|| soma.to_ascii_lowercase())
    })
}

fn agora() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Deixa os dois programas prontos e conferidos. Com tudo no lugar e a
/// conferência de hoje feita, não vai à rede. `forcar` confere de novo já
/// (depois de uma falha). Sem rede, a versão que existe continua valendo.
/// `None` = a pessoa cancelou.
pub fn preparar(
    cache: &Path,
    fetch: &dyn Fn(&str) -> Result<Corpo>,
    forcar: bool,
    progresso: &dyn Fn(u64, Option<u64>),
    cancelado: &dyn Fn() -> bool,
) -> Result<Option<Programas>> {
    let (motor, nome) =
        desta_maquina().ok_or_else(|| AppError("a busca no YouTube não existe para este computador".into()))?;
    let motor = match acessorios::baixar(motor, cache, fetch, |_, _| {}, cancelado)? {
        Some(m) => m,
        None => return Ok(None),
    };
    match atualizar(cache, nome, fetch, forcar, agora(), progresso, cancelado)? {
        Some(ytdlp) => Ok(Some(Programas { ytdlp, motor })),
        None => Ok(None),
    }
}

/// O yt-dlp no cache, na versão do último lançamento. O registro ao lado
/// guarda "<soma> <quando>": a soma é a do arquivo que foi conferido.
fn atualizar(
    cache: &Path,
    nome: &str,
    fetch: &dyn Fn(&str) -> Result<Corpo>,
    forcar: bool,
    agora: u64,
    progresso: &dyn Fn(u64, Option<u64>),
    cancelado: &dyn Fn() -> bool,
) -> Result<Option<PathBuf>> {
    let destino = cache.join(nome);
    let registro = cache.join(format!("{nome}.conferido"));
    let guardado = std::fs::read_to_string(&registro).ok().and_then(|t| {
        let mut p = t.split_whitespace();
        Some((p.next()?.to_string(), p.next()?.parse::<u64>().ok()?))
    });
    // conferido é o que se executa: a soma é do ARQUIVO, a cada uso
    let inteiro = guardado
        .as_ref()
        .filter(|(soma, _)| soma_do_arquivo(&destino).as_deref() == Some(soma))
        .cloned();
    if let Some((_, quando)) = &inteiro {
        if !forcar && agora.saturating_sub(*quando) < VALIDADE {
            return Ok(Some(destino));
        }
    }

    let publicada = fetch(&format!("{LANCAMENTO}SHA2-256SUMS")).and_then(|c| {
        let mut t = String::new();
        c.bytes.take(64 * 1024).read_to_string(&mut t).map_err(|_| AppError(ERRO_SEM_INTERNET.into()))?;
        soma_publicada(&t, nome).ok_or_else(|| AppError(ERRO_MUDOU.into()))
    });
    let publicada = match (publicada, &inteiro) {
        (Ok(s), _) => s,
        (Err(_), Some(_)) => return Ok(Some(destino)),
        (Err(e), None) => return Err(e),
    };
    if inteiro.as_ref().is_some_and(|(s, _)| *s == publicada) {
        let _ = std::fs::write(&registro, format!("{publicada} {agora}"));
        return Ok(Some(destino));
    }

    match baixar_programa(cache, nome, &publicada, fetch, progresso, cancelado) {
        Ok(true) => {
            std::fs::write(&registro, format!("{publicada} {agora}"))
                .map_err(|_| AppError("não foi possível salvar o programa neste computador".into()))?;
            Ok(Some(destino))
        }
        Ok(false) => Ok(None),
        // a atualização falhou, mas a versão de ontem está inteira
        Err(_) if inteiro.is_some() => Ok(Some(destino)),
        Err(e) => Err(e),
    }
}

fn soma_do_arquivo(path: &Path) -> Option<String> {
    use sha2::{Digest, Sha256};
    let mut f = std::fs::File::open(path).ok()?;
    let mut h = Sha256::new();
    std::io::copy(&mut f, &mut h).ok()?;
    Some(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// Baixa ao lado, confere a soma do disco e só então troca. `false` = cancelado.
fn baixar_programa(
    cache: &Path,
    nome: &str,
    soma: &str,
    fetch: &dyn Fn(&str) -> Result<Corpo>,
    progresso: &dyn Fn(u64, Option<u64>),
    cancelado: &dyn Fn() -> bool,
) -> Result<bool> {
    let sem_espaco = |_| AppError("não foi possível salvar o programa neste computador. Veja se há espaço no disco".into());
    std::fs::create_dir_all(cache).map_err(sem_espaco)?;
    let parcial = Apaga(cache.join(format!("{nome}.parcial")));
    let corpo = fetch(&format!("{LANCAMENTO}{nome}"))?;
    let (total, mut origem) = (corpo.total, corpo.bytes);
    let mut f = std::fs::File::create(&parcial.0).map_err(sem_espaco)?;
    let mut buf = vec![0u8; 64 * 1024];
    let mut feitos = 0u64;
    progresso(0, total);
    loop {
        if cancelado() {
            return Ok(false);
        }
        let n = origem.read(&mut buf).map_err(|_| AppError(ERRO_SEM_INTERNET.into()))?;
        if n == 0 {
            break;
        }
        f.write_all(&buf[..n]).map_err(sem_espaco)?;
        feitos += n as u64;
        progresso(feitos, total);
    }
    f.sync_all().map_err(sem_espaco)?;
    drop(f);
    if soma_do_arquivo(&parcial.0).as_deref() != Some(soma) {
        return Err(AppError("o download do programa veio com defeito. Tente de novo".into()));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&parcial.0, std::fs::Permissions::from_mode(0o755)).map_err(sem_espaco)?;
    }
    std::fs::rename(&parcial.0, cache.join(nome)).map_err(sem_espaco)?;
    Ok(true)
}

struct Apaga(PathBuf);
impl Drop for Apaga {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

// ---------------------------------------------------------------------------
// Rodar o yt-dlp
// ---------------------------------------------------------------------------

/// Encerra o programa E os filhos dele: o yt-dlp de um arquivo só se
/// desempacota e roda num processo filho, que sobreviveria ao pai.
fn encerrar(filho: &mut std::process::Child) {
    #[cfg(unix)]
    unsafe {
        libc::kill(-(filho.id() as i32), libc::SIGKILL);
    }
    #[cfg(windows)]
    {
        let _ = processo::comando_sem_janela(Path::new("taskkill"))
            .args(["/T", "/F", "/PID", &filho.id().to_string()])
            .output();
    }
    let _ = filho.kill();
    let _ = filho.wait();
}

/// Roda com os argumentos comuns; `linha` recebe cada linha da saída.
/// `None` = cancelado. `Err` já vem traduzido.
fn rodar(p: &Programas, args: &[&str], mut linha: impl FnMut(&str), cancelado: &dyn Fn() -> bool) -> Result<Option<()>> {
    let mut motor = std::ffi::OsString::from("quickjs:");
    motor.push(&p.motor);
    let mut cmd = processo::comando_sem_janela(&p.ytdlp);
    cmd.args(["--ignore-config", "--no-warnings", "--no-js-runtimes", "--js-runtimes"])
        .arg(motor)
        .args(["--encoding", "utf-8", "--socket-timeout", "20", "--retries", "5"])
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut filho = processo::iniciar(&mut cmd).map_err(|_| AppError(ERRO_NAO_ABRE.into()))?;

    let (envia, recebe) = std::sync::mpsc::channel::<(bool, String)>();
    let ler = |fonte: Box<dyn Read + Send>, erro: bool, envia: std::sync::mpsc::Sender<(bool, String)>| {
        std::thread::spawn(move || {
            let mut r = std::io::BufReader::new(fonte);
            let mut b = Vec::new();
            while matches!(r.read_until(b'\n', &mut b), Ok(n) if n > 0) {
                if envia.send((erro, String::from_utf8_lossy(&b).trim_end().to_string())).is_err() {
                    break;
                }
                b.clear();
            }
        })
    };
    ler(Box::new(filho.stdout.take().expect("stdout")), false, envia.clone());
    ler(Box::new(filho.stderr.take().expect("stderr")), true, envia);

    let mut stderr = String::new();
    let mut ultimo_sinal = Instant::now();
    loop {
        if cancelado() {
            encerrar(&mut filho);
            return Ok(None);
        }
        match recebe.recv_timeout(Duration::from_millis(150)) {
            Ok((erro, l)) => {
                ultimo_sinal = Instant::now();
                if erro {
                    stderr.push_str(&l);
                    stderr.push('\n');
                } else {
                    linha(&l);
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                if ultimo_sinal.elapsed() > SILENCIO_MAXIMO {
                    encerrar(&mut filho);
                    return Err(AppError(ERRO_SEM_INTERNET.into()));
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    let status = filho.wait().map_err(|_| AppError(ERRO_NAO_ABRE.into()))?;
    if status.success() {
        return Ok(Some(()));
    }
    if stderr.trim().is_empty() || status.code().is_some_and(crate::transcricao::e_falha_ao_abrir_no_windows) {
        return Err(AppError(ERRO_NAO_ABRE.into()));
    }
    Err(AppError(traduzir_erro(&stderr)))
}

/// Vale conferir se saiu versão nova e tentar outra vez?
pub fn pode_ser_versao_velha(e: &AppError) -> bool {
    e.0.starts_with(ERRO_MUDOU)
}

// ---------------------------------------------------------------------------
// Procurar
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Achado {
    pub id: String,
    /// O título como está no YouTube.
    pub titulo: String,
    pub canal: String,
    pub segundos: Option<u64>,
    /// O palpite para a etiqueta; a pessoa confere antes de trazer.
    pub nome: String,
    pub quem_canta: String,
}

fn id_valido(id: &str) -> bool {
    id.len() == 11 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn buscar(p: &Programas, texto: &str, cancelado: &dyn Fn() -> bool) -> Result<Vec<Achado>> {
    let texto = texto.split_whitespace().collect::<Vec<_>>().join(" ");
    if texto.is_empty() {
        return Ok(Vec::new());
    }
    let mut achados = Vec::new();
    let pedido = format!("ytsearch15:{texto}");
    rodar(p, &["--flat-playlist", "--dump-json", "--", &pedido], |l| achados.extend(ler_achado(l)), cancelado)?;
    Ok(achados)
}

/// Uma linha do `--dump-json`. Canal, lista e transmissão ao vivo ficam fora.
pub fn ler_achado(linha: &str) -> Option<Achado> {
    let v: serde_json::Value = serde_json::from_str(linha).ok()?;
    let t = |c: &str| v[c].as_str().unwrap_or("").trim().to_string();
    let id = t("id");
    if !id_valido(&id) || t("title").is_empty() || matches!(t("live_status").as_str(), "is_live" | "is_upcoming") {
        return None;
    }
    let segundos = v["duration"].as_f64().filter(|d| *d > 0.0).map(|d| d.round() as u64);
    let canal = if t("channel").is_empty() { t("uploader") } else { t("channel") };
    let confiavel = v["channel_is_verified"].as_bool() == Some(true)
        || t("description").starts_with("Provided to YouTube")
        || canal.ends_with(" - Topic");
    let canal = canal.trim_end_matches(" - Topic").to_string();
    let (nome, quem_canta) = palpite(&t("title"), &canal, confiavel);
    Some(Achado { id, titulo: t("title"), canal, segundos, nome, quem_canta })
}

/// "Luiz Gonzaga - Asa Branca (Clipe Oficial)" → ("Asa Branca", "Luiz Gonzaga").
/// Sem traço, quem canta é o canal só quando ele é mesmo de artista; senão
/// fica vazio, que a pessoa (ou o "Completar") preenche.
pub fn palpite(titulo: &str, canal: &str, canal_confiavel: bool) -> (String, String) {
    const RUIDO: &[&str] = &[
        "oficial", "official", "clipe", "clip", "video", "vídeo", "audio", "áudio", "lyric", "lyrics", "letra",
        "legendado", "hd", "hq", "4k", "remaster", "remastered", "remasterizado", "visualizer",
    ];
    let mut limpo = String::new();
    let mut resto = titulo;
    while let Some(a) = resto.find(['(', '[']) {
        let Some(f) = resto[a..].find([')', ']']) else { break };
        let dentro = resto[a + 1..a + f].to_lowercase();
        limpo.push_str(&resto[..a]);
        if !dentro.split(|c: char| !c.is_alphanumeric()).any(|p| RUIDO.contains(&p)) {
            limpo.push_str(&resto[a..=a + f]);
        }
        resto = &resto[a + f + 1..];
    }
    limpo.push_str(resto);
    // "… | Clipe Oficial #EternoGonzagão": some a etiqueta e o pedaço que só
    // anuncia o tipo do vídeo
    let tem_ruido = |s: &str| s.to_lowercase().split(|c: char| !c.is_alphanumeric()).any(|p| RUIDO.contains(&p));
    let limpo = limpo
        .split('|')
        .enumerate()
        .filter(|(i, s)| *i == 0 || !tem_ruido(s))
        .map(|(_, s)| s.split_whitespace().filter(|p| !p.starts_with('#')).collect::<Vec<_>>().join(" "))
        .collect::<Vec<_>>()
        .join(" - ");
    let arrumar = |s: &str| {
        s.split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .trim_matches(|c: char| c.is_whitespace() || "-–—|#\"“”".contains(c))
            .to_string()
    };
    let igual = |a: &str, b: &str| !a.is_empty() && a.to_lowercase() == b.to_lowercase();
    let partes: Vec<String> = limpo
        .replace(['–', '—'], "-")
        .split(" - ")
        .map(arrumar)
        .filter(|s| !s.is_empty())
        .collect();
    match partes.as_slice() {
        // "Asa Branca - Luiz Gonzaga", no canal do próprio
        [nome, artista] if igual(artista, canal) => (nome.clone(), artista.clone()),
        [artista, nome] => (nome.clone(), artista.clone()),
        _ => {
            let nome = arrumar(&limpo);
            let nome = if nome.is_empty() { titulo.trim().to_string() } else { nome };
            (nome, if canal_confiavel { canal.to_string() } else { String::new() })
        }
    }
}

// ---------------------------------------------------------------------------
// Baixar (para ouvir ou para trazer)
// ---------------------------------------------------------------------------

/// O áudio já baixado deste vídeo, se houver.
pub fn baixado(id: &str, pasta: &Path) -> Option<PathBuf> {
    ["m4a", "mp4"].iter().map(|e| pasta.join(format!("{id}.{e}"))).find(|p| p.is_file())
}

/// Baixa o som do vídeo para `pasta` (na pasta do app). `progresso` de 0 a 100.
pub fn baixar(
    p: &Programas,
    id: &str,
    pasta: &Path,
    progresso: &dyn Fn(u8),
    cancelado: &dyn Fn() -> bool,
) -> Result<Option<PathBuf>> {
    if !id_valido(id) {
        return Err(AppError(ERRO_INDISPONIVEL.into()));
    }
    if let Some(pronto) = baixado(id, pasta) {
        return Ok(Some(pronto));
    }
    // numa subpasta própria, e só depois no lugar: um download cortado no meio
    // nunca passa por pronto
    let obra = pasta.join(format!("baixando-{id}"));
    let _ = std::fs::remove_dir_all(&obra);
    std::fs::create_dir_all(&obra).map_err(|_| AppError("não há espaço para baixar a música neste computador".into()))?;
    let saida = obra.join("%(id)s.%(ext)s");
    let endereco = format!("https://www.youtube.com/watch?v={id}");
    let fim = rodar(
        p,
        &[
            // só o que o `conversao.rs` lê: AAC em MP4. O Opus/WebM fica fora
            "-f", "ba[ext=m4a]/ba[acodec^=mp4a]/b[ext=mp4][acodec^=mp4a]",
            "--no-playlist", "--no-mtime", "--fixup", "never", "--newline",
            "--progress-template", "download:CANC %(progress._percent_str)s",
            "-o", &saida.to_string_lossy(),
            "--", &endereco,
        ],
        |l| {
            if let Some(n) = l.strip_prefix("CANC ").and_then(|n| n.trim().trim_end_matches('%').parse::<f64>().ok()) {
                progresso(n.clamp(0.0, 100.0) as u8);
            }
        },
        cancelado,
    );
    let achado = baixado(id, &obra);
    let resultado = match (fim, achado) {
        (Err(e), _) => Err(e),
        (Ok(None), _) => Ok(None),
        (Ok(Some(())), None) => Err(AppError(ERRO_INDISPONIVEL.into())),
        (Ok(Some(())), Some(de)) => {
            let para = pasta.join(de.file_name().expect("nome"));
            std::fs::rename(&de, &para)
                .map(|_| Some(para))
                .map_err(|_| AppError("não há espaço para baixar a música neste computador".into()))
        }
    };
    let _ = std::fs::remove_dir_all(&obra);
    resultado
}

// ---------------------------------------------------------------------------
// Trazer para a biblioteca
// ---------------------------------------------------------------------------

/// O MP3 pronto, com a etiqueta: nome, quem canta e de onde veio.
pub fn montar_mp3(baixado: &Path, temporarios: &Path, id: &str, nome: &str, quem_canta: &str) -> Result<Vec<u8>> {
    let mp3 = conversao::so_o_som(baixado)?;
    std::fs::create_dir_all(temporarios).map_err(|_| AppError("não foi possível preparar a música".into()))?;
    let t = Apaga(temporarios.join(format!("trazida-{}-{id}.mp3", std::process::id())));
    std::fs::write(&t.0, &mp3).map_err(|_| AppError("não há espaço para preparar a música neste computador".into()))?;
    let mut tag = Id3v2Tag::new();
    tag.set_title(nome.trim().to_string());
    if !quem_canta.trim().is_empty() {
        tag.set_artist(quem_canta.trim().to_string());
    }
    tag.insert(Frame::UserText(ExtendedTextFrame::new(
        TextEncoding::UTF8,
        "VEIO_DO_YOUTUBE".to_string(),
        format!("https://www.youtube.com/watch?v={id}"),
    )));
    let erro = |_| AppError("a música não passou na conferência. Nada foi criado na sua pasta".into());
    tag.save_to_path(&t.0, WriteOptions::default()).map_err(erro)?;
    let pronto = std::fs::read(&t.0).map_err(|_| AppError("não foi possível preparar a música".into()))?;
    let lido = lofty::mpeg::MpegFile::read_from(&mut std::io::Cursor::new(&pronto), ParseOptions::new()).map_err(erro)?;
    if lido.properties().duration().is_zero() {
        return Err(AppError("a música não passou na conferência. Nada foi criado na sua pasta".into()));
    }
    Ok(pronto)
}

/// Nome de arquivo que vale no Windows, no Mac e no Linux.
pub fn nome_de_arquivo(nome: &str, quem_canta: &str) -> String {
    let limpar = |s: &str| {
        s.chars()
            .map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { ' ' } else { c })
            .collect::<String>()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
    };
    let (n, q) = (limpar(nome), limpar(quem_canta));
    let junto = if q.is_empty() { n } else { format!("{n} - {q}") };
    let curto: String = junto.chars().take(100).collect();
    let curto = curto.trim_matches(|c: char| c == '.' || c.is_whitespace()).to_string();
    // nomes que o Windows reserva para aparelhos
    let base = curto.split('.').next().unwrap_or("").to_uppercase();
    let reservado = matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (base.len() == 4 && (base.starts_with("COM") || base.starts_with("LPT")) && base.as_bytes()[3].is_ascii_digit());
    if curto.is_empty() || reservado {
        format!("Música {curto}").trim().to_string()
    } else {
        curto
    }
}

/// Cria o arquivo NOVO em `pasta` e o põe na biblioteca. `pasta` tem de ser
/// uma das pastas do app, ou estar dentro de uma. Nome repetido ganha "(2)".
pub fn salvar(conn: &Connection, pasta: &Path, nome: &str, quem_canta: &str, mp3: &[u8]) -> Result<Song> {
    if nome.trim().is_empty() {
        return Err(AppError("escreva o nome da música".into()));
    }
    let sem_pasta = || AppError("esta pasta não está no Cancioneiro. Escolha outra".into());
    let real = std::fs::canonicalize(pasta).map_err(|_| sem_pasta())?;
    let registrada = db::list_folders(conn)?
        .into_iter()
        .find(|f| std::fs::canonicalize(&f.path).is_ok_and(|c| real.starts_with(c)))
        .filter(|_| real.is_dir())
        .ok_or_else(sem_pasta)?;

    let base = nome_de_arquivo(nome, quem_canta);
    for n in 1..1000 {
        let arquivo = if n == 1 { format!("{base}.mp3") } else { format!("{base} ({n}).mp3") };
        // o caminho como a biblioteca o escreve, para a próxima varredura
        // reconhecer o mesmo arquivo
        let caminho = pasta.join(arquivo);
        let mut f = match std::fs::OpenOptions::new().write(true).create_new(true).open(&caminho) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => return Err(AppError("não foi possível gravar nesta pasta. Escolha outra".into())),
        };
        let gravou = f.write_all(mp3).and_then(|_| f.sync_all()).is_ok();
        drop(f);
        if !gravou || std::fs::read(&caminho).ok().as_deref() != Some(mp3) {
            // só apaga o que ESTA função acabou de criar
            let _ = std::fs::remove_file(&caminho);
            return Err(AppError("não há espaço para gravar a música nesta pasta".into()));
        }
        indexer::index_single_file(conn, registrada.id, &caminho)?;
        let texto = caminho.to_string_lossy();
        return db::list_songs(conn)?
            .into_iter()
            .find(|s| s.file_path == texto)
            .ok_or_else(|| AppError("a música foi salva, mas só aparece quando o aplicativo for reaberto".into()));
    }
    Err(AppError("já há músicas demais com este nome nesta pasta".into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    fn corpo(b: &[u8]) -> Result<Corpo> {
        Ok(Corpo { total: Some(b.len() as u64), bytes: Box::new(std::io::Cursor::new(b.to_vec())) })
    }

    fn soma(b: &[u8]) -> String {
        acessorios::sha256_dos_bytes(b)
    }

    /// Um "GitHub" com a versão `v` do programa.
    fn github<'a>(v: &'static [u8], idas: &'a Cell<u32>) -> impl Fn(&str) -> Result<Corpo> + 'a {
        move |url| {
            idas.set(idas.get() + 1);
            if url.ends_with("SHA2-256SUMS") {
                corpo(format!("{}  outro\n{}  prog\n", "0".repeat(64), soma(v)).as_bytes())
            } else {
                corpo(v)
            }
        }
    }

    fn rodar_atualizar(d: &Path, f: &dyn Fn(&str) -> Result<Corpo>, forcar: bool, t: u64) -> Result<Option<PathBuf>> {
        atualizar(d, "prog", f, forcar, t, &|_, _| {}, &|| false)
    }

    #[test]
    fn baixa_uma_vez_e_confere_de_novo_no_dia_seguinte() {
        let d = tempfile::tempdir().unwrap();
        let idas = Cell::new(0);
        let p = rodar_atualizar(d.path(), &github(b"v1", &idas), false, 1000).unwrap().unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"v1");
        assert_eq!(idas.get(), 2);
        rodar_atualizar(d.path(), &github(b"v2", &idas), false, 2000).unwrap();
        assert_eq!(idas.get(), 2, "no mesmo dia não vai à rede");
        rodar_atualizar(d.path(), &github(b"v2", &idas), false, 1000 + VALIDADE).unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"v2", "no dia seguinte, a versão nova");
        rodar_atualizar(d.path(), &github(b"v3", &idas), true, 1001 + VALIDADE).unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"v3", "depois de uma falha, na hora");
    }

    #[test]
    fn sem_rede_a_versao_que_existe_continua_valendo() {
        let d = tempfile::tempdir().unwrap();
        let idas = Cell::new(0);
        let sem_rede = |_: &str| -> Result<Corpo> { Err(AppError("sem conexão".into())) };
        assert!(rodar_atualizar(d.path(), &sem_rede, false, 1).is_err());
        rodar_atualizar(d.path(), &github(b"v1", &idas), false, 1).unwrap();
        assert!(rodar_atualizar(d.path(), &sem_rede, true, 9 + VALIDADE).unwrap().is_some());
    }

    #[test]
    fn programa_com_defeito_nunca_fica_no_lugar() {
        let d = tempfile::tempdir().unwrap();
        let troca = |url: &str| {
            if url.ends_with("SHA2-256SUMS") { corpo(format!("{}  prog", soma(b"certo")).as_bytes()) } else { corpo(b"errado") }
        };
        assert!(rodar_atualizar(d.path(), &troca, false, 1).is_err());
        assert_eq!(std::fs::read_dir(d.path()).unwrap().count(), 0);
        // estragado depois de instalado: baixa outro
        let idas = Cell::new(0);
        let p = rodar_atualizar(d.path(), &github(b"v1", &idas), false, 5).unwrap().unwrap();
        std::fs::write(&p, b"estragado").unwrap();
        rodar_atualizar(d.path(), &github(b"v1", &idas), false, 6).unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"v1");
    }

    #[test]
    fn so_os_enderecos_dos_programas() {
        assert!(destino_permitido("https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe"));
        assert!(!destino_permitido("https://github.com/outro/yt-dlp/x"));
    }

    #[test]
    fn o_palpite_do_nome_e_de_quem_canta() {
        let p = |t, c, v| {
            let (n, q) = palpite(t, c, v);
            format!("{n}|{q}")
        };
        assert_eq!(p("Luiz Gonzaga - Asa Branca (Clipe Oficial)", "Canal X", false), "Asa Branca|Luiz Gonzaga");
        assert_eq!(p("Asa Branca - Luiz Gonzaga [HD]", "Luiz Gonzaga", true), "Asa Branca|Luiz Gonzaga");
        assert_eq!(p("Asa Branca", "Luiz Gonzaga", true), "Asa Branca|Luiz Gonzaga");
        assert_eq!(p("Asa Branca", "Nilton Roberto", false), "Asa Branca|");
        assert_eq!(p("Asa Branca (Ao Vivo)", "X", false), "Asa Branca (Ao Vivo)|");
        assert_eq!(p("Almir Sater – Tocando em Frente", "X", false), "Tocando em Frente|Almir Sater");
        assert_eq!(p("(Vídeo Oficial)", "X", false), "(Vídeo Oficial)|");
        assert_eq!(p("Luiz Gonzaga - Asa Branca | Clipe Oficial #EternoGonzagão", "X", false), "Asa Branca|Luiz Gonzaga");
        assert_eq!(p("ASA BRANCA  -   LUIZ GONZAGA  #", "Luiz Gonzaga", true), "ASA BRANCA|LUIZ GONZAGA");
        assert_eq!(p("Aberta (sem fim", "X", false), "Aberta (sem fim|");
    }

    #[test]
    fn le_a_linha_da_busca_e_descarta_o_que_nao_e_musica() {
        let a = ler_achado(r#"{"id":"P6cP1rUfyNo","title":"Asa Branca","duration":170,"channel":"Luiz Gonzaga","description":"Provided to YouTube by RCA"}"#).unwrap();
        assert_eq!((a.nome.as_str(), a.quem_canta.as_str(), a.segundos), ("Asa Branca", "Luiz Gonzaga", Some(170)));
        assert!(ler_achado(r#"{"id":"UC7nhtHuj_4Q_EL2gaMmnwZA","title":"Canal"}"#).is_none());
        assert!(ler_achado(r#"{"id":"P6cP1rUfyNo","title":"Rádio","live_status":"is_live"}"#).is_none());
        assert!(ler_achado("lixo").is_none());
    }

    #[test]
    fn os_erros_na_lingua_de_quem_le() {
        assert_eq!(traduzir_erro("ERROR: [youtube] x: Sign in to confirm you’re not a bot."), ERRO_ROBO);
        assert_eq!(traduzir_erro("ERROR: [youtube] x: Video unavailable"), ERRO_INDISPONIVEL);
        assert_eq!(traduzir_erro("ERROR: <urlopen error [Errno 11001] getaddrinfo failed>"), ERRO_SEM_INTERNET);
        let d = traduzir_erro("ERROR: [youtube] x: nsig extraction failed; please report this issue on https://…");
        assert!(d.contains("nsig extraction failed") && !d.contains("please report"), "{d}");
        assert!(pode_ser_versao_velha(&AppError(d)));
    }

    #[test]
    fn nome_de_arquivo_que_vale_em_todo_sistema() {
        assert_eq!(nome_de_arquivo("Asa Branca", "Luiz Gonzaga"), "Asa Branca - Luiz Gonzaga");
        assert_eq!(nome_de_arquivo("Quem é você?", "AC/DC"), "Quem é você - AC DC");
        assert_eq!(nome_de_arquivo("../../fora", ""), "fora");
        assert_eq!(nome_de_arquivo("con", ""), "Música con");
        assert_eq!(nome_de_arquivo("???", ""), "Música");
        assert!(nome_de_arquivo(&"á".repeat(300), "").chars().count() <= 100);
    }
}
