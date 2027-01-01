//! V17 — trazer música da internet: o que se prova é que o arquivo entra só
//! numa pasta do app, nunca por cima de outro, e que o programa de fora é
//! tratado direito (progresso, cancelamento, erro). O yt-dlp aqui é um script.

use cancioneiro_lib::{db, indexer, writer, youtube};
use std::fs;
use std::path::{Path, PathBuf};

fn m4a() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/dados/m4a_com_nome_de_mp3.mp3")
}

fn biblioteca() -> (tempfile::TempDir, rusqlite::Connection, PathBuf) {
    let d = tempfile::tempdir().unwrap();
    let raiz = fs::canonicalize(d.path()).unwrap();
    fs::create_dir(raiz.join("Rosa")).unwrap();
    let conn = db::open_in_memory().unwrap();
    db::add_folder(&conn, raiz.to_str().unwrap()).unwrap();
    (d, conn, raiz)
}

#[test]
fn vira_mp3_com_a_etiqueta_conferida_e_entra_na_biblioteca() {
    let (_d, conn, raiz) = biblioteca();
    let app = tempfile::tempdir().unwrap();
    let mp3 = youtube::montar_mp3(&m4a(), app.path(), "P6cP1rUfyNo", "Asa Branca", "Luiz Gonzaga").unwrap();
    assert_eq!(fs::read_dir(app.path()).unwrap().count(), 0, "sem temporário esquecido");
    let s = youtube::salvar(&conn, &raiz.join("Rosa"), "Asa Branca", "Luiz Gonzaga", &mp3).unwrap();
    assert!(s.file_path.ends_with("Asa Branca - Luiz Gonzaga.mp3"));
    assert_eq!((s.title.as_str(), s.artist.as_deref()), ("Asa Branca", Some("Luiz Gonzaga")));
    assert!((s.duration_seconds.unwrap() - 3).abs() <= 1);
    // é um MP3 como os outros: aceita letra, e a varredura não o duplica
    writer::write_tags(&conn, s.id, &s.title, s.artist.as_deref(), Some("letra"), None, None).unwrap();
    let pasta = db::list_folders(&conn).unwrap()[0].id;
    indexer::scan_folder(&conn, pasta, |_, _| {}).unwrap();
    let todas = db::list_songs(&conn).unwrap();
    assert_eq!(todas.len(), 1);
    assert!(todas[0].has_lyrics);
}

#[test]
fn nunca_por_cima_de_outra_musica() {
    let (_d, conn, raiz) = biblioteca();
    let app = tempfile::tempdir().unwrap();
    let mp3 = youtube::montar_mp3(&m4a(), app.path(), "P6cP1rUfyNo", "X", "").unwrap();
    fs::write(raiz.join("X.mp3"), b"a da pessoa").unwrap();
    let s = youtube::salvar(&conn, &raiz, "X", "", &mp3).unwrap();
    assert!(s.file_path.ends_with("X (2).mp3"));
    assert_eq!(fs::read(raiz.join("X.mp3")).unwrap(), b"a da pessoa");
}

#[test]
fn so_dentro_das_pastas_do_app() {
    let (_d, conn, raiz) = biblioteca();
    let fora = tempfile::tempdir().unwrap();
    assert!(youtube::salvar(&conn, fora.path(), "X", "", b"x").is_err());
    assert!(youtube::salvar(&conn, &raiz.join("Rosa").join("..").join(".."), "X", "", b"x").is_err());
    assert!(youtube::salvar(&conn, &raiz.join("nao existe"), "X", "", b"x").is_err());
    assert!(youtube::salvar(&conn, &raiz, "  ", "", b"x").is_err());
    assert_eq!(fs::read_dir(fora.path()).unwrap().count(), 0);
}

#[cfg(unix)]
mod programa {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::time::{Duration, Instant};

    fn falso(dir: &Path, corpo: &str) -> youtube::Programas {
        let p = dir.join("yt-dlp");
        fs::write(&p, format!("#!/bin/sh\n{corpo}\n")).unwrap();
        fs::set_permissions(&p, fs::Permissions::from_mode(0o755)).unwrap();
        youtube::Programas { ytdlp: p, motor: dir.join("qjs") }
    }

    #[test]
    fn a_busca_le_as_linhas_e_o_texto_nunca_vira_opcao() {
        let d = tempfile::tempdir().unwrap();
        let p = falso(d.path(), &format!(
            r#"for a; do echo "$a"; done > {0}/args; echo '{{"id":"P6cP1rUfyNo","title":"Asa Branca","channel":"Y"}}'; echo lixo"#,
            d.path().display()));
        let r = youtube::buscar(&p, "  --exec rm   x ", &|| false).unwrap();
        assert_eq!(r.len(), 1);
        let args = fs::read_to_string(d.path().join("args")).unwrap();
        assert!(args.ends_with("--\nytsearch15:--exec rm x\n"), "{args}");
    }

    #[test]
    fn baixa_com_progresso_e_guarda_para_a_proxima() {
        let d = tempfile::tempdir().unwrap();
        let p = falso(d.path(), r#"while [ "$1" != "-o" ]; do shift; done
echo "CANC  40.5%"; echo "CANC 100%"; printf som > "$(dirname "$2")/P6cP1rUfyNo.m4a"; echo vez >> "$(dirname "$0")/vezes""#);
        let pasta = d.path().join("t");
        let vistos = std::cell::RefCell::new(vec![]);
        for _ in 0..2 {
            let r = youtube::baixar(&p, "P6cP1rUfyNo", &pasta, &|n| vistos.borrow_mut().push(n), &|| false).unwrap().unwrap();
            assert_eq!(fs::read(r).unwrap(), b"som");
        }
        assert_eq!(*vistos.borrow(), [40, 100]);
        assert_eq!(fs::read_to_string(d.path().join("vezes")).unwrap(), "vez\n");
        assert_eq!(fs::read_dir(&pasta).unwrap().count(), 1, "sem sobra do download");
        assert!(youtube::baixar(&p, "../../etc/x", &pasta, &|_| {}, &|| false).is_err());
    }

    #[test]
    fn cancelar_encerra_o_programa_e_os_filhos() {
        let d = tempfile::tempdir().unwrap();
        let p = falso(d.path(), &format!("(sleep 3; touch {0}/vivo) & sleep 30", d.path().display()));
        let inicio = Instant::now();
        let r = youtube::baixar(&p, "P6cP1rUfyNo", &d.path().join("t"), &|_| {}, &|| inicio.elapsed() > Duration::from_millis(300));
        assert!(r.unwrap().is_none());
        assert!(inicio.elapsed() < Duration::from_secs(3));
        std::thread::sleep(Duration::from_millis(3300));
        assert!(!d.path().join("vivo").exists(), "o filho também parou");
    }

    #[test]
    fn a_falha_chega_traduzida() {
        let d = tempfile::tempdir().unwrap();
        let p = falso(d.path(), "echo 'ERROR: [youtube] x: Video unavailable' >&2; exit 1");
        let e = youtube::baixar(&p, "P6cP1rUfyNo", &d.path().join("t"), &|_| {}, &|| false).unwrap_err();
        assert_eq!(e.to_string(), youtube::ERRO_INDISPONIVEL);
    }
}

/// De verdade, com a internet e os programas de verdade. Fora da suíte comum:
/// `cargo test --test youtube -- --ignored`. É o que o CI roda nos quatro
/// sistemas — o download em si não dá para provar lá, porque o YouTube barra
/// servidores ("não é um robô").
#[test]
#[ignore]
fn de_verdade_prepara_e_busca() {
    let d = tempfile::tempdir().unwrap();
    let fetch = |url: &str| {
        assert!(youtube::destino_permitido(url));
        // pelo curl: nas máquinas de teste a internet passa por certificados
        // que só o sistema conhece
        let r = std::process::Command::new("curl").args(["-fsSL", url]).output().unwrap();
        if !r.status.success() {
            return Err(cancioneiro_lib::error::AppError(String::from_utf8_lossy(&r.stderr).into()));
        }
        Ok(cancioneiro_lib::acessorios::Corpo { total: None, bytes: Box::new(std::io::Cursor::new(r.stdout)) })
    };
    let p = youtube::preparar(d.path(), &fetch, false, &|_, _| {}, &|| false).unwrap().unwrap();
    let saida = std::process::Command::new(&p.motor).arg("--version").output();
    println!("motor: {saida:?}");
    let t = std::time::Instant::now();
    let r = youtube::buscar(&p, "asa branca luiz gonzaga", &|| false).unwrap();
    println!("busca em {:?}: {:#?}", t.elapsed(), r.iter().take(3).collect::<Vec<_>>());
    assert!(r.len() >= 5);
    match youtube::baixar(&p, &r[0].id, &d.path().join("t"), &|n| print!("{n} "), &|| false) {
        Ok(Some(m)) => {
            let mp3 = youtube::montar_mp3(&m, d.path(), &r[0].id, &r[0].nome, &r[0].quem_canta).unwrap();
            println!("BAIXOU DE VERDADE: {} bytes de MP3", mp3.len());
        }
        outro => {
            let e = outro.unwrap_err().to_string();
            println!("download: {e}");
            assert_eq!(e, youtube::ERRO_ROBO);
        }
    }
}
