import { useEffect, useMemo, useRef, useState } from "react";
import { getBackend } from "../lib/api";
import { linhasQueSoPreenchem, montarAplicacoes } from "../lib/aplicacao";
import { opcoesDePasta } from "../lib/curadoria";
import { buildFolderTree, folderName, isUnderFolder } from "../lib/folderTree";
import { formatTime } from "../lib/formatTime";
import type { AchadoNoYoutube, ProgressoDoYoutube, Song } from "../lib/types";
import { novoScanId } from "../stores/enrichStore";
import { useLibraryStore } from "../stores/libraryStore";
import { usePlayerStore } from "../stores/playerStore";
import { useUiStore } from "../stores/uiStore";

const PRINCIPAL =
  "min-h-12 rounded-xl bg-brand-fill px-5 text-[17px] font-semibold text-white hover:bg-brand-fill-hover disabled:bg-disabled";
const SECUNDARIO =
  "min-h-12 rounded-xl border-2 border-border-strong bg-surface px-4 text-[16px] font-semibold text-ink hover:bg-surface-hover disabled:opacity-50";
const CAMPO =
  "min-h-12 w-full rounded-xl border-2 border-border-strong bg-surface px-4 text-[18px] text-ink outline-none focus:border-brand";

const semErro = (e: unknown) => String(e).replace(/^Error:\s*/, "");
const igualar = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();

/** O que o app está fazendo agora, com palavras. */
export function textoDoProgresso(p: ProgressoDoYoutube | null, fazendo: "buscar" | "ouvir" | "trazer", megas: number): string {
  const pct = p?.porcento != null ? ` ${p.porcento}%` : "";
  if (p?.fase === "programa") return `Baixando o programa que procura no YouTube (cerca de ${megas} MB, só de vez em quando)…${pct}`;
  if (p?.fase === "salvando") return "Guardando a música na sua pasta…";
  if (fazendo === "buscar") return "Procurando no YouTube…";
  return `Baixando a música…${pct}`;
}

/**
 * Depois de trazer: o mesmo "Completar", só para esta música e só no que está
 * vazio. Devolve se achou a letra. Falhar aqui não desfaz nada: a música já
 * está na biblioteca.
 */
async function completar(song: Song): Promise<boolean> {
  const b = getBackend();
  const p = await b.enrichSongScan(song.id, novoScanId(), song.title, song.artist);
  const linhas = p ? linhasQueSoPreenchem([p], {}, new Set(), {}) : [];
  if (!p || linhas.length === 0) return false;
  const [r] = await b.enrichApply(
    montarAplicacoes([p], linhas, { gravadas: {}, applyErrors: {}, consentiu: () => false }),
  );
  return r?.song?.has_lyrics === true;
}

/**
 * V17 — "Trazer música da internet": procura no YouTube, deixa ouvir, confere o
 * nome e guarda na pasta que a pessoa escolher. Uma janela só, um passo por
 * vez: procurar → conferir → pronto.
 */
export function TrazerMusica({ procurando }: { procurando: string }) {
  const [existe, setExiste] = useState<{ pronto: boolean; megas: number } | null>(null);
  const [aberta, setAberta] = useState(false);

  useEffect(() => {
    let vivo = true;
    Promise.resolve()
      .then(() => getBackend().youtubeSituacao())
      .then((s) => vivo && setExiste(s.disponivel ? s : null))
      .catch(() => {});
    return () => {
      vivo = false;
    };
  }, [aberta]);

  if (!existe) return null;
  return (
    <>
      <button
        type="button"
        data-guia="trazer-musica"
        onClick={() => setAberta(true)}
        className="mt-3 inline-flex min-h-11 items-center gap-2 rounded-xl border-2 border-brand bg-surface px-4 text-[16px] font-semibold text-brand hover:bg-brand-soft baixa:mt-1.5 muito-baixa:hidden"
      >
        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" /></svg>
        Trazer música da internet
      </button>
      {aberta && (
        <Janela inicial={procurando} pronto={existe.pronto} megas={existe.megas} fechar={() => setAberta(false)} />
      )}
    </>
  );
}

function Janela({
  inicial,
  pronto,
  megas,
  fechar,
}: {
  inicial: string;
  pronto: boolean;
  megas: number;
  fechar: () => void;
}) {
  const [texto, setTexto] = useState(inicial);
  const [achados, setAchados] = useState<AchadoNoYoutube[] | null>(null);
  const [escolhido, setEscolhido] = useState<AchadoNoYoutube | null>(null);
  const [trazida, setTrazida] = useState<{ song: Song; pasta: string; letra: "procurando" | "achou" | "nao" } | null>(null);
  const [fazendo, setFazendo] = useState<"buscar" | "ouvir" | "trazer" | null>(null);
  const [progresso, setProgresso] = useState<ProgressoDoYoutube | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [ouvindo, setOuvindo] = useState<{ id: string; src: string } | null>(null);
  const job = useRef("");

  useEffect(() => {
    let sair: (() => void) | undefined;
    let vivo = true;
    void getBackend()
      .onYoutubeProgresso((p) => {
        if (p.job_id === job.current) setProgresso(p);
      })
      .then((u) => (vivo ? (sair = u) : u()));
    return () => {
      vivo = false;
      sair?.();
      // fechar no meio cancela, e o que foi baixado só para ouvir vai embora
      const b = getBackend();
      void (job.current ? b.youtubeCancelar(job.current) : Promise.resolve()).then(() => b.youtubeLimpar()).catch(() => {});
    };
  }, []);

  useEffect(() => {
    const tecla = (e: KeyboardEvent) => e.key === "Escape" && !job.current && fechar();
    window.addEventListener("keydown", tecla);
    return () => window.removeEventListener("keydown", tecla);
  }, [fechar]);

  /** Um trabalho por vez; devolve null quando cancelado ou com erro na tela. */
  async function trabalhar<T>(oque: "buscar" | "ouvir" | "trazer", f: (id: string) => Promise<T | null>): Promise<T | null> {
    if (job.current) return null;
    const id = novoScanId();
    job.current = id;
    setFazendo(oque);
    setProgresso(null);
    setErro(null);
    try {
      return await f(id);
    } catch (e) {
      setErro(semErro(e));
      return null;
    } finally {
      job.current = "";
      setFazendo(null);
    }
  }

  async function procurar() {
    if (!texto.trim()) return;
    setOuvindo(null);
    const r = await trabalhar("buscar", (id) => getBackend().youtubeBuscar(texto.trim(), id));
    if (r) setAchados(r);
  }

  async function ouvir(a: AchadoNoYoutube) {
    if (ouvindo?.id === a.id) return setOuvindo(null);
    setOuvindo(null);
    const caminho = await trabalhar("ouvir", (id) => getBackend().youtubeBaixar(a.id, id));
    if (!caminho) return;
    usePlayerStore.getState().setPlaying(false);
    setOuvindo({ id: a.id, src: getBackend().fileSrc(caminho) });
  }

  async function trazer(a: AchadoNoYoutube, nome: string, quemCanta: string, pasta: string) {
    setOuvindo(null);
    const song = await trabalhar("trazer", (id) => getBackend().youtubeTrazer(a.id, pasta, nome, quemCanta, id));
    if (!song) return;
    useUiStore.getState().setPastaDasTrazidas(pasta);
    setTrazida({ song, pasta, letra: "procurando" });
    await useLibraryStore.getState().loadLibrary();
    let letra = false;
    try {
      letra = await completar(song);
      if (letra) await useLibraryStore.getState().loadLibrary();
    } catch {
      // sem letra por enquanto; "Completar" continua à mão
    }
    setTrazida((t) => (t?.song.id === song.id ? { ...t, letra: letra ? "achou" : "nao" } : t));
  }

  const estado = (
    <>
      {fazendo && (
        <div role="status" className="flex flex-wrap items-center gap-3 rounded-xl bg-brand-soft px-4 py-3 text-[17px] text-brand-strong">
          <span className="min-w-0 flex-1">{textoDoProgresso(progresso, fazendo, megas)}</span>
          <button type="button" onClick={() => void getBackend().youtubeCancelar(job.current)} className={SECUNDARIO}>
            Cancelar
          </button>
        </div>
      )}
      {erro && (
        <p role="alert" className="rounded-xl bg-warning-soft px-4 py-3 text-[17px] text-ink">
          Não deu certo: {erro}.
        </p>
      )}
    </>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="trazer-titulo"
        className="flex max-h-full w-full max-w-3xl flex-col gap-4 overflow-y-auto rounded-2xl bg-surface p-6 shadow-xl max-sm:p-4"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 id="trazer-titulo" className="text-[24px] font-bold text-ink">
            {trazida ? "Pronto!" : escolhido ? "Confira antes de guardar" : "Trazer música da internet"}
          </h2>
          <button type="button" onClick={fechar} className={SECUNDARIO}>
            Fechar
          </button>
        </div>

        {trazida ? (
          <>
            <p className="text-[19px] leading-relaxed text-ink-secondary">
              <strong className="text-ink">{trazida.song.title}</strong> já está na pasta{" "}
              <strong className="text-ink">{folderName(trazida.pasta)}</strong>.
            </p>
            <p role="status" className="text-[17px] text-ink-secondary">
              {trazida.letra === "procurando"
                ? "Procurando a letra…"
                : trazida.letra === "achou"
                  ? "A letra também foi encontrada e guardada."
                  : "A letra não foi encontrada nos sites. Dá para escrever em “Editar”, ou pedir ao computador em “Organizar minhas músicas”."}
            </p>
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                autoFocus
                className={PRINCIPAL}
                onClick={() => {
                  const song = useLibraryStore.getState().allSongs.find((s) => s.id === trazida.song.id) ?? trazida.song;
                  useLibraryStore.getState().select(song.id);
                  usePlayerStore.getState().playSong(song);
                  fechar();
                }}
              >
                Ouvir agora
              </button>
              <button
                type="button"
                className={SECUNDARIO}
                onClick={() => {
                  setTrazida(null);
                  setEscolhido(null);
                  setAchados(null);
                  setTexto("");
                }}
              >
                Trazer outra música
              </button>
            </div>
          </>
        ) : escolhido ? (
          <Conferir
            achado={escolhido}
            ocupado={fazendo !== null}
            voltar={() => {
              setErro(null);
              setEscolhido(null);
            }}
            trazer={(n, q, p) => void trazer(escolhido, n, q, p)}
          >
            {estado}
          </Conferir>
        ) : (
          <>
            <form
              data-guia="youtube-busca"
              className="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                void procurar();
              }}
            >
              <label htmlFor="youtube-texto" className="text-[17px] text-ink-secondary">
                Escreva o nome da música e quem canta. O app procura no YouTube para você.
              </label>
              <div className="flex flex-wrap gap-3">
                <input
                  id="youtube-texto"
                  type="text"
                  autoFocus
                  value={texto}
                  onChange={(e) => setTexto(e.target.value)}
                  placeholder="Por exemplo: Asa Branca Luiz Gonzaga"
                  className={`${CAMPO} min-w-0 flex-1 basis-64 placeholder:text-ink-tertiary`}
                />
                <button type="submit" disabled={!texto.trim() || fazendo !== null} className={PRINCIPAL}>
                  Procurar
                </button>
              </div>
              {!pronto && achados === null && fazendo === null && (
                <p className="text-[15px] text-ink-secondary">
                  Na primeira vez, o app baixa um programa de cerca de {megas} MB para fazer a busca. Pode levar alguns
                  minutos.
                </p>
              )}
              {estado}
            </form>
            {achados !== null && achados.length === 0 && fazendo === null && (
              <p className="text-[17px] text-ink-secondary">Nada encontrado. Tente com outras palavras.</p>
            )}
            {achados !== null && achados.length > 0 && (
              <ul data-guia="youtube-resultados" aria-label="Encontradas no YouTube" className="flex flex-col divide-y divide-border">
                {achados.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-center gap-3 py-3">
                    <div className="min-w-0 flex-1 basis-60">
                      <p className="text-[17px] font-semibold text-ink">{a.titulo}</p>
                      <p className="text-[15px] text-ink-secondary">
                        {a.canal}
                        {a.segundos !== null && ` · ${formatTime(a.segundos)}`}
                      </p>
                      {ouvindo?.id === a.id && (
                        <audio
                          src={ouvindo.src}
                          autoPlay
                          controls
                          aria-label={`Ouvindo ${a.titulo}`}
                          className="mt-2 w-full"
                          onError={() => {
                            setOuvindo(null);
                            setErro("este computador não conseguiu tocar a música aqui. Dá para trazer mesmo assim");
                          }}
                        />
                      )}
                    </div>
                    <button type="button" disabled={fazendo !== null} onClick={() => void ouvir(a)} aria-label={`${ouvindo?.id === a.id ? "Parar" : "Ouvir"} ${a.titulo}`} className={SECUNDARIO}>
                      {ouvindo?.id === a.id ? "Parar" : "Ouvir"}
                    </button>
                    <button
                      type="button"
                      disabled={fazendo !== null}
                      aria-label={`Trazer ${a.titulo}`}
                      onClick={() => {
                        setOuvindo(null);
                        setErro(null);
                        setEscolhido(a);
                      }}
                      className={PRINCIPAL}
                    >
                      Trazer
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>
    </div>
  );
}

/** O nome, quem canta e a pasta, antes de criar o arquivo. */
function Conferir({
  achado,
  ocupado,
  voltar,
  trazer,
  children,
}: {
  achado: AchadoNoYoutube;
  ocupado: boolean;
  voltar: () => void;
  trazer: (nome: string, quemCanta: string, pasta: string) => void;
  children: React.ReactNode;
}) {
  const folders = useLibraryStore((s) => s.folders);
  const allSongs = useLibraryStore((s) => s.allSongs);
  const filtro = useLibraryStore((s) => s.folderFilter);
  const ultima = useUiStore((s) => s.pastaDasTrazidas);
  // a mesma árvore da lateral, sem o "Toda a biblioteca": aqui é UMA pasta
  const opcoes = useMemo(
    () => opcoesDePasta(buildFolderTree(allSongs, folders)).filter((o) => o.path !== ""),
    [allSongs, folders],
  );
  const [nome, setNome] = useState(achado.nome);
  const [quemCanta, setQuemCanta] = useState(achado.quem_canta);
  const [pasta, setPasta] = useState(
    () => [filtro, ultima].find((p) => p && opcoes.some((o) => o.path === p)) ?? opcoes[0]?.path ?? "",
  );
  const repetida = allSongs.find((s) => igualar(s.title) === igualar(nome));
  const raiz = folders.find((f) => repetida && isUnderFolder(repetida.file_path, f.path));

  return (
    <form
      data-guia="youtube-conferir"
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        trazer(nome.trim(), quemCanta.trim(), pasta);
      }}
    >
      <label className="flex flex-col gap-1 text-[16px] font-semibold text-ink-secondary">
        Nome da música
        <input value={nome} onChange={(e) => setNome(e.target.value)} className={CAMPO} />
      </label>
      <label className="flex flex-col gap-1 text-[16px] font-semibold text-ink-secondary">
        Quem canta
        <input value={quemCanta} onChange={(e) => setQuemCanta(e.target.value)} placeholder="Pode deixar vazio" className={`${CAMPO} placeholder:text-ink-tertiary`} />
      </label>
      {quemCanta.trim() !== "" && (
        <div>
          <button
            type="button"
            className="rounded px-1 text-[16px] font-medium text-brand hover:bg-brand-soft"
            onClick={() => {
              setNome(quemCanta);
              setQuemCanta(nome);
            }}
          >
            ⇅ Está trocado? Inverter os dois
          </button>
        </div>
      )}
      <label className="flex flex-col gap-1 text-[16px] font-semibold text-ink-secondary">
        Guardar em qual pasta?
        <select value={pasta} onChange={(e) => setPasta(e.target.value)} className={CAMPO}>
          {opcoes.map((o) => (
            <option key={o.path} value={o.path}>
              {"\u00a0\u00a0\u00a0".repeat(o.nivel)}
              {o.label}
            </option>
          ))}
        </select>
      </label>
      {repetida && (
        <p className="rounded-xl bg-warning-soft px-4 py-3 text-[16px] text-ink">
          Você já tem uma música com este nome
          {repetida.artist ? `, de ${repetida.artist}` : ""}
          {raiz ? `, na pasta ${folderName(repetida.file_path.replace(/[\\/][^\\/]+$/, ""))}` : ""}. Se trazer mesmo
          assim, ficam as duas.
        </p>
      )}
      {children}
      <div className="flex flex-wrap justify-between gap-3">
        <button type="button" disabled={ocupado} onClick={voltar} className={SECUNDARIO}>
          Voltar para a lista
        </button>
        <button type="submit" disabled={ocupado || !nome.trim() || !pasta} className={PRINCIPAL}>
          Trazer para a biblioteca
        </button>
      </div>
    </form>
  );
}
