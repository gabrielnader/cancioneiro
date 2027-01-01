import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

/**
 * E2E dos fluxos críticos (seção 8 do PRD) — frontend real + IPC mockado.
 * Áudio é REAL: o Chromium decodifica os MP3s de fixtures/ servidos pelo Vite.
 */

const LETRA_TRECHO = "noite sem estrela";

/** Coleta erros de console/página para o check "sem erros nos fluxos padrão". */
function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("pageerror", (err) => errors.push(String(err)));
  return errors;
}

async function resetApp(page: Page, comTutorial = false) {
  await page.goto("/");
  await page.evaluate((comTutorial) => {
    localStorage.clear();
    // V16.6 — o primeiro uso guiado abre sozinho na biblioteca vazia; os
    // outros fluxos começam como quem já o viu
    if (!comTutorial) {
      localStorage.setItem("cancioneiro-ui", JSON.stringify({ state: { tutorialVisto: true }, version: 0 }));
    }
  }, comTutorial);
  await page.reload();
}

/**
 * V8/F18 — a varredura em lote mudou de endereço: saiu do ✎ da árvore de
 * pastas e passou a viver em Configurações → "Curadoria do acervo". Toda a
 * suíte passa por aqui, que é o caminho real da pessoa.
 */
async function dispararCuradoria(page: Page, pasta = "") {
  await page.getByRole("button", { name: "Organizar minhas músicas" }).click();
  await page.getByLabel("Pasta a curar").selectOption(pasta);
  await page.getByRole("button", { name: "Completar agora" }).click();
}

/**
 * V15 — a conferência mostra UMA sugestão por vez. Avança com "Decidir depois"
 * até a sugestão que contém `texto` aparecer (ou a fila acabar).
 */
async function irAteASugestao(page: Page, texto: string | RegExp) {
  const conferir = page.getByRole("dialog", { name: "Conferir sugestões" });
  await expect(conferir).toBeVisible({ timeout: 20000 });
  for (let i = 0; i < 10; i++) {
    if ((await conferir.getByText(texto).count()) > 0) return conferir;
    const depois = conferir.getByRole("button", { name: "Decidir depois" });
    if ((await depois.count()) === 0) break;
    await depois.click();
  }
  throw new Error(`a sugestão com "${texto}" não apareceu na conferência`);
}

async function addMockFolder(page: Page) {
  await page.getByRole("button", { name: "Adicionar pasta" }).first().click();
  await expect(page.getByText("3 músicas indexadas.")).toBeVisible();
  await expect(page.getByText("Coração Sertanejo")).toBeVisible();
}

test.describe("Primeiro uso guiado e “Como faço?” (V16.6/V16.7)", () => {
  /** O balão do guia, pelo texto que ele mostra agora. */
  const balao = (page: Page, texto: RegExp) => page.locator("section[role=dialog]").filter({ hasText: texto });

  test("o tutorial do começo termina guiando na tela de verdade", async ({ page }) => {
    const errors = trackErrors(page);
    await resetApp(page, true);
    await expect(page.getByRole("dialog", { name: "Bem-vindo ao Cancioneiro" })).toBeVisible();
    await page.getByRole("button", { name: "Próximo" }).click();
    const passo2 = page.getByRole("dialog", { name: "A pasta das músicas" });
    await passo2.getByRole("button", { name: "Adicionar pasta" }).click();
    await expect(passo2.getByText(/Sua pasta já está no app/)).toBeVisible();
    await page.getByRole("button", { name: "Próximo" }).click();
    await page.getByRole("button", { name: "Me mostre na tela" }).click();

    // achar: escrever na busca faz o guia andar sozinho
    await expect(balao(page, /escreva um pedaço da letra/)).toBeVisible();
    await expect(page.getByTestId("guia-luz")).toBeVisible();
    await page.getByLabel("Procurar uma música").fill("coração");
    await balao(page, /músicas encontradas/).getByRole("button", { name: "Entendi" }).click();
    // tocar: o clique no botão verde de verdade faz o guia andar
    await expect(balao(page, /botão verde/)).toBeVisible();
    await page.getByRole("button", { name: /^Tocar / }).first().click();
    await balao(page, /Aqui embaixo/).getByRole("button", { name: "Entendi" }).click();
    await balao(page, /Esqueceu como faz/).getByRole("button", { name: "Entendi" }).click();
    await page.getByRole("dialog").filter({ hasText: "Pronto!" }).getByRole("button", { name: "Fechar" }).click();
    await expect(page.getByTestId("guia-luz")).toHaveCount(0);

    // não volta ao reabrir; volta pelo botão de Configurações
    await page.reload();
    await expect(page.getByText("Coração Sertanejo")).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: "Organizar minhas músicas" }).click();
    await page.getByRole("button", { name: "Ver o tutorial de novo" }).click();
    await expect(page.getByText("Passo 1 de 3")).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("“Como faço?”: criar uma lista, pôr música nela e escrever uma anotação", async ({ page }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);
    const comoFaco = async (pergunta: string) => {
      await page.getByRole("button", { name: "Como faço?" }).click();
      await page.getByRole("button", { name: pergunta }).click();
    };
    const pronto = () => page.getByRole("dialog").filter({ hasText: "Pronto!" });

    await comoFaco("Como eu crio uma lista de músicas?");
    await expect(balao(page, /Nova lista/)).toBeVisible();
    await page.getByRole("button", { name: "Nova lista" }).click();
    await expect(balao(page, /Escreva o nome da lista/)).toBeVisible();
    await page.getByPlaceholder("Nome da playlist").fill("Sessão de sábado");
    await page.getByRole("button", { name: "Criar" }).click();
    await expect(pronto()).toBeVisible();
    await pronto().getByRole("button", { name: "Fechar" }).click();

    await comoFaco("Como eu ponho uma música numa lista?");
    await page.getByTestId("por-na-lista").first().click();
    await expect(balao(page, /em qual lista/)).toBeVisible();
    await page.locator("[data-guia=menu-de-listas]").getByRole("button", { name: "Sessão de sábado" }).click();
    await expect(pronto()).toBeVisible();
    await pronto().getByRole("button", { name: "Fechar" }).click();

    await comoFaco("Como eu escrevo uma anotação?");
    await expect(balao(page, /Clique no nome de uma música/)).toBeVisible();
    await page.getByText("Coração Sertanejo").click();
    await page.getByRole("button", { name: "+ Escrever uma anotação" }).click();
    await page.getByTestId("anotacoes-editor").locator("textarea").fill("tom de ré");
    await page.getByRole("button", { name: "Salvar" }).click();
    await expect(pronto()).toBeVisible();
    await pronto().getByRole("button", { name: "Fechar" }).click();
    await expect(page.getByTestId("anotacoes")).toContainText("tom de ré");

    // a letra: escolhida a música, o guia mostra onde ela fica
    await comoFaco("Como eu vejo a letra de uma música?");
    await expect(balao(page, /A letra aparece aqui/)).toBeVisible();
    await balao(page, /A letra aparece aqui/).getByRole("button", { name: "Entendi" }).click();
    await balao(page, /“Aa”/).getByRole("button", { name: "Entendi" }).click();
    await pronto().getByRole("button", { name: "Fechar" }).click();

    // "Sair do passo a passo" sai no meio
    await comoFaco("Como eu deixo a letra maior?");
    await page.getByRole("button", { name: "Sair do passo a passo" }).click();
    await expect(page.getByTestId("guia-luz")).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

test("“Como faço?” de Organizar: completar, escrever letras, conferir, tema e o que não existe agora", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const errors = trackErrors(page);
  await resetApp(page);
  await addMockFolder(page);
  const balao = page.locator("section[role=dialog]").last();
  const comoFaco = async (pergunta: string) => {
    await page.getByRole("button", { name: "Como faço?" }).click();
    await page.getByRole("button", { name: pergunta }).click();
  };
  const entendi = () => balao.getByRole("button", { name: "Entendi" }).click();
  const fechar = () =>
    page.getByRole("dialog").filter({ hasText: "Pronto!" }).getByRole("button", { name: "Fechar" }).click();

  // completar: vai para Organizar, mostra a pasta e o tempo, e o botão
  await comoFaco("Como eu completo nome, cantor e letra das músicas?");
  await expect(balao).toContainText("Organizar minhas músicas");
  await page.getByRole("button", { name: "Organizar minhas músicas" }).click();
  await expect(balao).toContainText("Toda a biblioteca");
  await entendi();
  await expect(balao).toContainText("pasta pequena");
  await expect(page.getByTestId("guia-luz")).toBeVisible();
  await entendi();
  await expect(page.getByRole("dialog").filter({ hasText: "vazio é preenchido sozinho" })).toBeVisible();
  await fechar();

  // escrever as letras: já em Organizar, começa pelo cartão
  await comoFaco("Como eu escrevo as letras ouvindo a música?");
  await expect(balao).toContainText("nenhum site conhece");
  await entendi();
  await expect(balao).toContainText("vale também para escrever");
  await entendi();
  await expect(balao).toContainText(/Baixar|Começar agora/);
  await entendi();
  await expect(page.getByRole("dialog").filter({ hasText: "Pronto!" })).toBeVisible();
  await fechar();

  // conferir sem nada esperando: a frase do que fazer, e não um clique impossível
  await comoFaco("Como eu confiro as sugestões?");
  await expect(balao).toContainText("não há nada esperando", { timeout: 5000 });
  await entendi();
  await expect(page.getByTestId("guia-luz")).toHaveCount(0);

  // consertar sem nenhum arquivo para consertar
  await comoFaco("Uma música diz que “não aceita gravação”. E agora?");
  await expect(balao).toContainText("nenhum arquivo precisa de conserto", { timeout: 5000 });
  await entendi();

  // tela escura: o clique no tema de verdade
  await comoFaco("Como eu deixo a tela clara ou escura?");
  await page.getByRole("radio", { name: "Escuro" }).click();
  await expect(page.getByRole("dialog").filter({ hasText: "Pronto!" })).toBeVisible();
  await fechar();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  // tema: volta para a lista e o clique no tema de verdade busca por ele
  await comoFaco("Como eu acho as músicas de um tema?");
  await expect(balao).toContainText("palavrinhas verdes");
  await page.getByTestId("tema-chip").first().click();
  await expect(balao).toContainText("músicas desse tema");
  await entendi();
  await fechar();
  expect(errors).toEqual([]);
});

test("“Como faço?”: conferir as sugestões por dentro da conferência", async ({ page }) => {
  test.setTimeout(60_000);
  await resetApp(page);
  await addMockFolder(page);
  await dispararCuradoria(page);
  const conferir = page.getByRole("dialog", { name: "Conferir sugestões" });
  await expect(conferir).toBeVisible({ timeout: 20000 });
  // a conferência cobre a tela: o "Como faço?" dela começa o guia de conferir
  await conferir.getByRole("button", { name: "Como faço?" }).click();
  const balao = page.locator("section[role=dialog]").last();
  await expect(balao).toContainText("como é hoje");
  await balao.getByRole("button", { name: "Entendi" }).click();
  await expect(balao).toContainText("Ouvir esta música");
  await balao.getByRole("button", { name: "Entendi" }).click();
  await expect(balao).toContainText("“Usar o novo” grava");
});

test("trazer música da internet: procurar, ouvir, conferir, escolher a pasta e guardar (V17)", async ({ page }) => {
  const errors = trackErrors(page);
  await resetApp(page);
  await expect(page.getByRole("button", { name: "Trazer música da internet" })).toHaveCount(0); // sem pasta
  await addMockFolder(page);
  await page.getByLabel("Procurar uma música").fill("asa branca");
  await page.getByRole("button", { name: "Trazer música da internet" }).click();
  const janela = page.getByRole("dialog");
  // o que a pessoa já tinha escrito vem junto
  await expect(janela.getByLabel(/Escreva o nome da música/)).toHaveValue("asa branca");
  await expect(janela).toContainText("cerca de 40 MB");
  await janela.getByRole("button", { name: "Procurar" }).click();
  await expect(janela.getByRole("listitem")).toHaveCount(3);
  await janela.getByRole("button", { name: "Ouvir Asa Branca", exact: true }).click();
  await expect(janela.getByLabel("Ouvindo Asa Branca")).toBeVisible();
  await janela.getByRole("button", { name: "Trazer Coração Sertanejo" }).click();
  await expect(janela).toContainText("Você já tem uma música com este nome");
  await janela.getByRole("button", { name: "Voltar para a lista" }).click();
  await janela.getByRole("button", { name: "Trazer Asa Branca", exact: true }).click();
  await expect(janela.getByLabel("Quem canta")).toHaveValue("Luiz Gonzaga");
  await janela.getByRole("button", { name: /Inverter/ }).click();
  await expect(janela.getByLabel("Nome da música")).toHaveValue("Luiz Gonzaga");
  await janela.getByRole("button", { name: /Inverter/ }).click();
  await expect(janela.getByLabel("Guardar em qual pasta?")).toHaveValue("/musicas/mock");
  await janela.getByRole("button", { name: "Trazer para a biblioteca" }).click();
  await expect(janela).toContainText("já está na pasta mock");
  await expect(janela.getByRole("status")).not.toContainText("Procurando a letra");
  await janela.getByRole("button", { name: "Fechar" }).click();
  await page.getByRole("button", { name: "Limpar busca" }).click();
  await expect(page.getByRole("option").filter({ hasText: "Asa Branca" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("trazer música: a falha aparece com a frase, e o “Como faço?” acompanha (V17)", async ({ page }) => {
  await resetApp(page);
  await addMockFolder(page);
  await page.getByRole("button", { name: "Como faço?" }).click();
  await page.getByRole("button", { name: "Como eu trago uma música nova da internet?" }).click();
  const balao = page.locator("section[role=dialog]").last();
  await page.getByRole("button", { name: "Trazer música da internet" }).click();
  await expect(balao).toContainText("clique em “Procurar”");
  const campo = page.getByLabel(/Escreva o nome da música/);
  await campo.fill("robô");
  await campo.press("Enter");
  await expect(page.getByRole("alert")).toContainText("não é um robô");
  await campo.fill("asa branca");
  await campo.press("Enter");
  await expect(balao).toContainText("Clique em “Ouvir”");
  await page.getByRole("button", { name: "Trazer Asa Branca", exact: true }).click();
  await expect(balao).toContainText("escolha em qual pasta");
});

test("“Como faço?” em janela estreita: o guia abre a gaveta das listas primeiro", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 700 });
  await resetApp(page);
  await addMockFolder(page);
  await page.getByRole("button", { name: "Como faço?" }).click();
  await page.getByRole("button", { name: "Como eu crio uma lista de músicas?" }).click();
  const balao = page.locator("section[role=dialog]");
  await expect(balao).toContainText("abrir as suas listas");
  await page.getByRole("button", { name: "Listas e pastas" }).click();
  await expect(balao).toContainText("Nova lista");
  await page.getByRole("button", { name: "Nova lista" }).click();
  await page.getByPlaceholder("Nome da playlist").fill("Ensaio");
  await page.getByRole("button", { name: "Criar" }).click();
  await expect(page.getByRole("dialog").filter({ hasText: "Pronto!" })).toBeVisible();
});

test.describe("Fluxo crítico: indexar → buscar → ver letra → tocar", () => {
  test("adicionar pasta indexa e lista as músicas — sem erros no console", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await expect(page.getByText("Sua biblioteca está vazia")).toBeVisible();
    await addMockFolder(page);
    await expect(page.getByText("Instrumental Sem Letra")).toBeVisible();
    await expect(page.getByText("sem_tags")).toBeVisible();
    // badge para músicas sem letra
    expect(await page.getByText("Sem letra", { exact: true }).count()).toBe(2);
    // seção 8 do PRD: sem erros no console nos fluxos padrão
    expect(errors).toEqual([]);
  });

  // V6 — as coordenadoras se organizam por nome de arquivo há anos: ele entra
  // como SOMA (segunda linha da lista, linha inteira no painel), nunca no lugar
  // do título.
  test("nome do arquivo aparece na linha e no painel, sem repetir o título", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);

    const linha = page
      .getByRole("option")
      .filter({ hasText: "Coração Sertanejo" })
      .first();
    const nome = linha.getByTestId("song-filename");
    await expect(nome).toHaveText("com_letra.mp3");
    // nome inteiro disponível na dica, para quando o nome for longo e truncar
    await expect(nome).toHaveAttribute("title", "com_letra.mp3");
    // o título continua sendo a informação principal da linha
    await expect(linha.getByText("Coração Sertanejo")).toBeVisible();

    // painel de detalhes: nome do arquivo por extenso, junto do título
    // (clicar na própria linha do nome seleciona — o alvo de clique não mudou)
    await nome.click();
    const panel = page.getByLabel("Painel de letra");
    await expect(panel.getByTestId("panel-filename")).toHaveText("com_letra.mp3");

    // música sem tags: o título JÁ é o nome do arquivo — nada é impresso duas vezes
    const semTags = page.getByRole("option").filter({ hasText: "sem_tags" }).first();
    await expect(semTags.getByTestId("song-filename")).toHaveCount(0);
    await semTags.getByText("sem_tags", { exact: true }).click();
    await expect(panel.getByTestId("panel-filename")).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  // Desde a V6 a altura da linha VARIA (nome do arquivo, snippet). O
  // virtualizador só remede a lista quando a contagem ou a chave dos itens
  // muda: trocar de lista mantendo a MESMA quantidade já desenhou as linhas
  // novas nas fatias das antigas — texto estourando a própria fatia e
  // sobrepondo a linha seguinte.
  test("trocar a lista mantendo a mesma quantidade não deixa a linha na fatia da lista anterior", async ({
    page,
  }) => {
    await resetApp(page);
    await addMockFolder(page);

    /** Cada linha tem de caber na fatia que a virtualização reservou. */
    async function fatiasComportam(): Promise<void> {
      const medidas = await page.evaluate(() =>
        [...document.querySelectorAll('[role="option"]')].map((linha) => {
          const fatia = linha.parentElement as HTMLElement;
          return {
            titulo: linha.textContent?.slice(0, 30) ?? "",
            fatia: fatia.getBoundingClientRect().height,
            linha: linha.getBoundingClientRect().height,
            topoFatia: fatia.getBoundingClientRect().top,
            baseLinha: linha.getBoundingClientRect().bottom,
          };
        }),
      );
      expect(medidas.length).toBeGreaterThan(0);
      for (const m of medidas) {
        expect(
          m.fatia,
          `"${m.titulo}": fatia de ${m.fatia}px para uma linha de ${m.linha}px`,
        ).toBeGreaterThanOrEqual(m.linha);
      }
      // e nenhuma linha invade a fatia da seguinte
      for (let i = 0; i < medidas.length - 1; i++) {
        expect(medidas[i].baseLinha).toBeLessThanOrEqual(
          medidas[i + 1].topoFatia + 0.5,
        );
      }
    }

    const search = page.getByPlaceholder("Um pedaço da letra, o nome ou quem canta");

    // 1 resultado sem snippet (casa pelo título) → fatia mais baixa
    await search.fill("sertanejo");
    await expect(page.getByText(/^1 música\s+encontrada$/)).toBeVisible();
    await expect(page.locator("mark")).toHaveCount(0);
    await fatiasComportam();

    // 1 resultado COM snippet (casa só pela letra) → a linha cresce, e a
    // contagem continua 1: é aqui que as medidas antigas eram reaproveitadas
    await search.fill(LETRA_TRECHO);
    await expect(page.getByText(/^1 música\s+encontrada$/)).toBeVisible();
    await expect(page.locator("mark").first()).toBeVisible();
    await fatiasComportam();

    // biblioteca inteira de volta (linhas de alturas diferentes entre si)
    await search.fill("");
    await expect(page.getByRole("option")).toHaveCount(3);
    await fatiasComportam();
  });

  test("buscar trecho que existe só na letra destaca o termo; sem acento também encontra", async ({
    page,
  }) => {
    await resetApp(page);
    await addMockFolder(page);

    const search = page.getByPlaceholder("Um pedaço da letra, o nome ou quem canta");
    await search.fill(LETRA_TRECHO);
    await expect(page.getByText(/^1 música\s+encontrada$/)).toBeVisible();
    await expect(page.getByText("Coração Sertanejo")).toBeVisible();
    // snippet com highlight
    await expect(page.locator("mark").first()).toBeVisible();

    // sem acento
    await search.fill("coracao");
    await expect(page.getByText("Coração Sertanejo")).toBeVisible();

    // caracteres especiais não quebram
    await search.fill('"*-()');
    await expect(page.getByRole("listbox", { name: "Músicas" })).toBeVisible();

    // sem resultados: mensagens exatas
    await search.fill("xyzinexistente");
    await expect(
      page.getByText('Nenhuma música encontrada para "xyzinexistente".'),
    ).toBeVisible();
    await expect(
      page.getByText("Tente outras palavras do trecho que você lembra, ou só uma palavra."),
    ).toBeVisible();

    // limpar restaura a biblioteca completa
    await search.fill("");
    await expect(page.getByText("Coração Sertanejo")).toBeVisible();
    await expect(page.getByText("Instrumental Sem Letra")).toBeVisible();

    // botão × limpa a busca e devolve o foco ao campo (V5 Q1)
    await search.fill("coracao");
    const limpar = page.getByRole("button", { name: "Limpar busca" });
    await expect(limpar).toBeVisible();
    await limpar.click();
    await expect(search).toHaveValue("");
    await expect(search).toBeFocused();
    await expect(limpar).toHaveCount(0);
    await expect(page.getByText("Instrumental Sem Letra")).toBeVisible();
  });

  // V8 — a outra metade do nome do arquivo: depois de VISÍVEL (V6), BUSCÁVEL.
  // "com_letra" só existe no nome do arquivo — as tags dizem "Coração
  // Sertanejo" / "Artista Teste" —, e um match assim não inventa snippet: o
  // trecho destacado continua sendo exclusividade da letra.
  test("buscar pelo nome do arquivo encontra a música, sem trecho destacado", async ({
    page,
  }) => {
    await resetApp(page);
    await addMockFolder(page);

    const search = page.getByPlaceholder("Um pedaço da letra, o nome ou quem canta");
    await search.fill("com_letra");
    await expect(page.getByText(/^1 música\s+encontrada$/)).toBeVisible();
    await expect(page.getByText("Coração Sertanejo")).toBeVisible();
    await expect(page.locator("mark")).toHaveCount(0);

    // a extensão não é conteúdo: digitar "mp3" não devolve o acervo inteiro
    await search.fill("mp3");
    await expect(
      page.getByText('Nenhuma música encontrada para "mp3".'),
    ).toBeVisible();
  });

  test("temas (V2): chips na lista, clique busca pelo tema e busca sem acento encontra", async ({
    page,
  }) => {
    await resetApp(page);
    await addMockFolder(page);

    // busca por tema sem acento ("agua" → tema "água")
    const search = page.getByPlaceholder("Um pedaço da letra, o nome ou quem canta");
    await search.fill("agua");
    await expect(page.getByText(/^1 música\s+encontrada$/)).toBeVisible();
    await expect(page.getByText("Coração Sertanejo")).toBeVisible();

    // chips visíveis na linha
    await search.fill("");
    const chip = page.getByRole("button", { name: "Tema: esperança" }).first();
    await expect(chip).toBeVisible();

    // clique no chip preenche a busca e filtra
    await chip.click();
    await expect(search).toHaveValue("esperança");
    await expect(page.getByText(/^1 música\s+encontrada$/)).toBeVisible();
    await expect(page.getByText("Coração Sertanejo")).toBeVisible();

    // chips também no painel de letra
    await page.getByText("Coração Sertanejo").first().click();
    const panel = page.getByLabel("Painel de letra");
    await expect(panel.getByRole("button", { name: "Tema: água" })).toBeVisible();
  });

  test("clique único mostra a letra e NÃO toca; duplo-clique toca", async ({
    page,
  }) => {
    await resetApp(page);
    await addMockFolder(page);

    await page.getByText("Coração Sertanejo").first().click();
    const panel = page.getByLabel("Painel de letra");
    await expect(panel.getByText("Quando o sol amanhecer")).toBeVisible();
    await expect(panel.getByText("Não há noite sem estrela")).toBeVisible();

    // não está tocando
    const audio = page.getByTestId("player-audio");
    await expect(audio).toHaveJSProperty("paused", true);

    // música sem letra: mensagem exata
    await page.getByText("Instrumental Sem Letra").first().click();
    await expect(
      panel.getByText("Esta música ainda não tem letra registrada."),
    ).toBeVisible();

    // duplo-clique toca de verdade (áudio real no Chromium) em < 500ms
    await page.getByText("Coração Sertanejo").first().dblclick();
    await expect(audio).toHaveJSProperty("paused", false, { timeout: 500 });
    await expect
      .poll(async () => audio.evaluate((a: HTMLAudioElement) => a.currentTime), {
        timeout: 3000,
      })
      .toBeGreaterThan(0);

    // seek pela barra de progresso reposiciona o áudio (±1s do ponto clicado);
    // reinicia a faixa e pausa para o teste ser determinístico
    await page.getByText("Coração Sertanejo").first().dblclick();
    await expect(audio).toHaveJSProperty("paused", false);
    await expect
      .poll(async () => audio.evaluate((a: HTMLAudioElement) => a.duration))
      .toBeGreaterThan(2);
    await page.getByRole("button", { name: "Pausar", exact: true }).click();
    await expect(audio).toHaveJSProperty("paused", true);
    const bar = page.getByRole("slider", { name: "Progresso da música" });
    const box = (await bar.boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height / 2);
    const duration = await audio.evaluate((a: HTMLAudioElement) => a.duration);
    await expect
      .poll(async () => audio.evaluate((a: HTMLAudioElement) => a.currentTime))
      .toBeGreaterThan(duration * 0.5 - 1);
    const t = await audio.evaluate((a: HTMLAudioElement) => a.currentTime);
    expect(Math.abs(t - duration * 0.5)).toBeLessThan(1);
  });

  test("selecionar com clique único e iniciar pelo botão ▶ Tocar da barra", async ({
    page,
  }) => {
    await resetApp(page);
    await addMockFolder(page);

    const audio = page.getByTestId("player-audio");
    // sem seleção: botão desabilitado
    await expect(page.getByRole("button", { name: "Tocar", exact: true })).toBeDisabled();

    await page.getByText("Coração Sertanejo").first().click();
    await expect(audio).toHaveJSProperty("paused", true);

    await page.getByRole("button", { name: "Tocar", exact: true }).click();
    await expect(audio).toHaveJSProperty("paused", false);
    await expect(page.getByRole("button", { name: "Pausar", exact: true })).toBeVisible();
  });

  test("espaço alterna play/pause fora da busca; dentro da busca digita espaço", async ({
    page,
  }) => {
    await resetApp(page);
    await addMockFolder(page);

    await page.getByText("Coração Sertanejo").first().dblclick();
    const audio = page.getByTestId("player-audio");
    await expect(audio).toHaveJSProperty("paused", false);

    await page.locator("body").click(); // tira o foco do campo
    await page.keyboard.press("Space");
    await expect(audio).toHaveJSProperty("paused", true);

    // espaço dentro do campo de busca insere espaço e não retoma o play
    const search = page.getByPlaceholder("Um pedaço da letra, o nome ou quem canta");
    await search.click();
    await search.pressSequentially("sol amanhecer");
    await expect(search).toHaveValue("sol amanhecer");
    await expect(audio).toHaveJSProperty("paused", true);

    // "/" foca a busca
    await page.locator("body").click();
    await page.keyboard.press("/");
    await expect(search).toBeFocused();
  });
});


test.describe("Persistência entre sessões (reload)", () => {
  test("volume, painel de letra e nível de fonte persistem", async ({ page }) => {
    await resetApp(page);
    await addMockFolder(page);

    // volume
    await page.getByLabel("Volume").fill("0.4");
    // painel de letra: oculta
    await page.getByRole("button", { name: "Ocultar detalhes" }).click();
    await expect(page.getByLabel("Painel de letra")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Mostrar detalhes" }),
    ).toBeVisible();

    await page.reload();
    await expect(page.getByLabel("Volume")).toHaveValue("0.4");
    await expect(page.getByLabel("Painel de letra")).toHaveCount(0);

    // reexibe e cicla fonte 16 → 20
    await page.getByRole("button", { name: "Mostrar detalhes" }).click();
    await page.getByText("Coração Sertanejo").first().click();
    const body = page.getByTestId("lyrics-body");
    await expect(body).toHaveCSS("font-size", "16px");
    await page.getByRole("button", { name: "Tamanho da fonte da letra" }).click();
    await expect(body).toHaveCSS("font-size", "20px");

    await page.reload();
    await page.getByText("Coração Sertanejo").first().click();
    await expect(page.getByTestId("lyrics-body")).toHaveCSS("font-size", "20px");
  });
});

test.describe("Playlists (F5)", () => {
  async function createPlaylistWithSongs(page: Page, name: string) {
    await page.getByRole("button", { name: "Nova lista" }).click();
    await page.getByPlaceholder("Nome da playlist").fill(name);
    await page.getByRole("button", { name: "Criar" }).click();
    // volta para a biblioteca para adicionar músicas
    await page.getByRole("button", { name: /^Todas as músicas/ }).click();
    for (const title of ["Coração Sertanejo", "Instrumental Sem Letra"]) {
      const row = page.getByRole("option").filter({ hasText: title }).first();
      // V15 — o botão é sempre visível, com palavra ("Pôr numa lista")
      await row.getByTestId("por-na-lista").click();
      // o menu é renderizado em portal (document.body)
      await page.getByRole("button", { name, exact: true }).click();
    }
    await page.getByRole("button", { name: new RegExp(name) }).first().click();
  }

  test("criar, adicionar, tocar em sequência automática e parar no fim", async ({
    page,
  }) => {
    test.setTimeout(45_000);
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);
    await createPlaylistWithSongs(page, "Culto");

    await expect(
      page.getByRole("listbox", { name: "Playlist Culto" }),
    ).toBeVisible();

    await page.getByRole("button", { name: "▶ Tocar playlist" }).click();
    const audio = page.getByTestId("player-audio");
    await expect(audio).toHaveJSProperty("paused", false);
    // primeira faixa (3s de duração real)
    await expect(
      page.getByRole("button", { name: "Pausar", exact: true }),
    ).toBeVisible();

    // avanço automático para a segunda (aguarda fim da primeira)
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const a = document.querySelector(
              "[data-testid=player-audio]",
            ) as HTMLAudioElement;
            return a.src;
          }),
        { timeout: 15_000 },
      )
      .toContain("sem_letra.mp3");
    await expect(audio).toHaveJSProperty("paused", false);

    // fim da última: para e o botão volta a ▶ (aria-label "Tocar")
    await expect(page.getByRole("button", { name: "Tocar", exact: true })).toBeVisible(
      { timeout: 15_000 },
    );
    await expect(audio).toHaveJSProperty("paused", true);
    // seção 8 do PRD: sem erros no console no fluxo de playlist
    expect(errors).toEqual([]);
  });

  test("mudar a ordem: Subir, Descer e arrastar — e a ordem fica guardada", async ({ page }) => {
    await resetApp(page);
    await addMockFolder(page);
    await createPlaylistWithSongs(page, "Ensaio");
    const list = page.getByRole("listbox", { name: "Playlist Ensaio" });
    const ordem = () => list.getByRole("option").evaluateAll((els) => els.map((e) => e.textContent ?? ""));
    const primeira = async () => (await ordem())[0];
    await expect.poll(primeira).toContain("Coração Sertanejo");

    // a primeira não sobe e a última não desce
    await expect(page.getByRole("button", { name: "Subir Coração Sertanejo" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Descer Instrumental Sem Letra" })).toBeDisabled();

    await page.getByRole("button", { name: "Subir Instrumental Sem Letra" }).click();
    await expect.poll(primeira).toContain("Instrumental Sem Letra");
    await page.getByRole("button", { name: "Descer Instrumental Sem Letra" }).click();
    await expect.poll(primeira).toContain("Coração Sertanejo");

    // arrastar a segunda para cima da primeira
    await list.getByRole("option").nth(1).dragTo(list.getByRole("option").nth(0));
    await expect.poll(primeira).toContain("Instrumental Sem Letra");

    await page.reload();
    await page.getByRole("button", { name: /^Ensaio/ }).click();
    await expect.poll(primeira).toContain("Instrumental Sem Letra");

    // e o "Como faço?" mostra os botões de verdade
    await page.getByRole("button", { name: "Como faço?" }).click();
    await page.getByRole("button", { name: "Como eu mudo a ordem das músicas numa lista?" }).click();
    await expect(page.locator("section[role=dialog]")).toContainText("Use as setas");
    await expect(page.getByTestId("guia-luz")).toBeVisible();
  });

  test("playlist persiste (ordem) após reload; item ausente é pulado com toast", async ({
    page,
  }) => {
    test.setTimeout(45_000);
    await resetApp(page);
    await addMockFolder(page);
    await createPlaylistWithSongs(page, "Domingo");

    // persiste após "reiniciar o app"
    await page.reload();
    await page.getByRole("button", { name: /^Domingo/ }).click();
    const list = page.getByRole("listbox", { name: "Playlist Domingo" });
    await expect(list.getByText("Coração Sertanejo")).toBeVisible();
    await expect(list.getByText("Instrumental Sem Letra")).toBeVisible();

    // simula sumiço do arquivo da primeira música
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__CANCIONEIRO_MOCK__._removeFileFromDisk(
        "/musicas/mock/com_letra.mp3",
      );
    });

    await page.getByRole("button", { name: "▶ Tocar playlist" }).click();
    await expect(
      page.getByText('Pulando "Coração Sertanejo": arquivo não encontrado.'),
    ).toBeVisible();
    // avançou para a segunda e está tocando
    const audio = page.getByTestId("player-audio");
    await expect(audio).toHaveJSProperty("paused", false);
    await expect
      .poll(async () => audio.evaluate((a: HTMLAudioElement) => a.src))
      .toContain("sem_letra.mp3");
  });

  test("tocar avulsa com arquivo ausente mostra o toast de erro exato", async ({
    page,
  }) => {
    await resetApp(page);
    await addMockFolder(page);
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__CANCIONEIRO_MOCK__._removeFileFromDisk(
        "/musicas/mock/com_letra.mp3",
      );
    });
    await page.getByText("Coração Sertanejo").first().dblclick();
    await expect(
      page.getByText(
        "Arquivo não encontrado: Coração Sertanejo. A música foi removida da biblioteca?",
      ),
    ).toBeVisible();
    const audio = page.getByTestId("player-audio");
    await expect(audio).toHaveJSProperty("paused", true);
  });
});

test.describe("V4", () => {
  test("editar metadados no app: salvar grava, toast exato e a busca encontra o novo título", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);

    // clique único seleciona; painel mostra o botão Editar
    await page.getByText("sem_tags", { exact: true }).first().click();
    const panel = page.getByLabel("Painel de letra");
    await panel.getByRole("button", { name: "Editar" }).click();

    await panel.getByLabel("Título").fill("Canção Editada");
    await panel.getByLabel("Artista").fill("Artista Editado");
    const temaInput = panel.getByPlaceholder("Adicionar tema");
    await temaInput.fill("fé");
    // V10.11 — o tema vira chip ao sair do campo (BUG v0.4). O Enter deixou de
    // parar aqui: ele grava a ficha inteira, e tem teste próprio logo abaixo.
    await temaInput.press("Tab");
    await expect(
      panel.getByRole("button", { name: "Remover tema fé" }),
    ).toBeVisible();

    await panel.getByRole("button", { name: "Salvar no arquivo" }).click();
    // toast exato com o basename do arquivo
    await expect(
      page.getByText("Alterações salvas em sem_tags.mp3."),
    ).toBeVisible();

    // sai do modo edição e o painel mostra o novo título/artista
    await expect(panel.getByLabel("Título")).toHaveCount(0);
    await expect(panel.getByText("Canção Editada")).toBeVisible();
    await expect(panel.getByText("Artista Editado")).toBeVisible();

    // reindexado: buscar pelo novo título encontra
    const search = page.getByPlaceholder("Um pedaço da letra, o nome ou quem canta");
    await search.fill("Canção Editada");
    await expect(page.getByText(/^1 música\s+encontrada$/)).toBeVisible();
    await expect(
      page.getByRole("option").filter({ hasText: "Canção Editada" }),
    ).toBeVisible();
    expect(errors).toEqual([]);
  });

  // V8/F18 — o "Buscar letra na internet" da V4 virou "Buscar dados na
  // internet": o funil inteiro nesta música, com o resultado na própria ficha.
  test("funil de uma música só no editor: resultado inline, usar preenche, sem conexão avisa", async ({
    page,
  }) => {
    await resetApp(page);
    await addMockFolder(page);

    await page.getByText("Instrumental Sem Letra").first().click();
    const panel = page.getByLabel("Painel de letra");
    await panel.getByRole("button", { name: "Editar" }).click();
    // o botão antigo não existe mais: uma porta só para "buscar na internet"
    await expect(
      panel.getByRole("button", { name: "Buscar letra na internet" }),
    ).toHaveCount(0);

    await panel.getByRole("button", { name: "Buscar dados na internet" }).click();
    // procedência e confiança à vista, e nada preenchido sem mandar
    await expect(panel.getByText("via LRCLIB")).toBeVisible();
    await expect(panel.getByText("MÉDIA", { exact: true })).toBeVisible();
    await expect(panel.getByLabel("Letra", { exact: true })).toHaveValue("");

    await panel.getByRole("button", { name: "Usar estes dados" }).click();
    await expect(panel.getByLabel("Letra", { exact: true })).toHaveValue(
      /Quando o sol amanhecer/,
    );
    // e continua sendo o "Salvar no arquivo" quem grava
    await panel.getByRole("button", { name: "Salvar no arquivo" }).click();
    await expect(page.getByText("Alterações salvas em sem_letra.mp3.")).toBeVisible();

    // rede caída: o aviso fica na ficha, não some como um toast — e a frase só
    // fala da internet porque NENHUMA fonte respondeu (V10.10)
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__CANCIONEIRO_MOCK__._offline = true;
    });
    await panel.getByRole("button", { name: "Editar" }).click();
    await panel.getByRole("button", { name: "Buscar dados na internet" }).click();
    await expect(
      panel.getByText("a internet parece estar fora do ar: nenhum site respondeu"),
    ).toBeVisible();
    await expect(
      panel.getByRole("button", { name: "Usar estes dados" }),
    ).toHaveCount(0);
  });

  // ~3% de cobertura no acervo real: "não achamos" é o desfecho mais comum.
  test("uma música sem nada a propor recebe o aviso honesto, não um erro", async ({
    page,
  }) => {
    await resetApp(page);
    await addMockFolder(page);

    // título já igual ao palpite do nome do arquivo, sem artista e sem letra
    await page.getByText("sem_tags", { exact: true }).first().click();
    const panel = page.getByLabel("Painel de letra");
    await panel.getByRole("button", { name: "Editar" }).click();
    await panel.getByLabel("Título").fill("sem tags");
    await panel.getByRole("button", { name: "Salvar no arquivo" }).click();
    await expect(page.getByText("Alterações salvas em sem_tags.mp3.")).toBeVisible();

    await panel.getByRole("button", { name: "Editar" }).click();
    await panel.getByRole("button", { name: "Buscar dados na internet" }).click();
    // ALTO-3b: o texto fala de "nada novo" — a busca ACONTECEU, e é só isso
    // que o `null` do backend passou a significar
    await expect(
      panel.getByText(/não achamos nada novo para esta música/),
    ).toBeVisible();
    // não lê como fracasso nem como "esta música está completa"
    await expect(panel.getByText(/Isso é comum/)).toBeVisible();
    // V9 — "nos sites de letra" saiu porque deixou de ser verdade (a etapa do
    // som não é site de letra), e a frase que mandava a pessoa para as
    // ferramentas de fora saiu no passe de redução
  });

  test("árvore de pastas: subpastas com contadores, clique filtra, chip remove o filtro", async ({
    page,
  }) => {
    await resetApp(page);
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__CANCIONEIRO_MOCK__._seedFolderTree();
    });
    await page.reload();

    // árvore: raiz "acervo" e subpastas "1" e "2" com contadores
    const root = page.getByRole("button", { name: "Pasta acervo", exact: true });
    await expect(root).toBeVisible();
    await expect(root).toContainText("2");
    // V12 — a árvore nasce FECHADA: as subpastas só aparecem depois da seta
    await page.getByRole("button", { name: "Abrir pasta acervo" }).click();
    const pasta1 = page.getByRole("button", { name: "Pasta 1", exact: true });
    const pasta2 = page.getByRole("button", { name: "Pasta 2", exact: true });
    await expect(pasta1).toContainText("1");
    await expect(pasta2).toContainText("1");

    // clicar em "1" filtra a lista para a subárvore de 1/
    await pasta1.click();
    const list = page.getByRole("listbox", { name: "Músicas" });
    await expect(list.getByText("Faixa Um")).toBeVisible();
    await expect(list.getByText("Faixa Dois")).toHaveCount(0);

    // chip removível no topo
    const chip = page.getByRole("button", { name: "Remover filtro de pasta" });
    await expect(chip).toBeVisible();
    await expect(chip).toContainText("📁 1");

    // busca digitada refina DENTRO do filtro
    const search = page.getByPlaceholder("Um pedaço da letra, o nome ou quem canta");
    await search.fill("faixa");
    await expect(page.getByText(/^1 música\s+encontrada$/)).toBeVisible();
    await search.fill("");

    // × limpa o filtro e restaura a biblioteca completa
    await chip.click();
    await expect(chip).toHaveCount(0);
    await expect(list.getByText("Faixa Um")).toBeVisible();
    await expect(list.getByText("Faixa Dois")).toBeVisible();

    // pasta RAIZ não filtra nem cria chip — equivale a Biblioteca (V5 Q2)
    await pasta2.click();
    await expect(chip).toBeVisible();
    await root.click();
    await expect(chip).toHaveCount(0);
    await expect(list.getByText("Faixa Um")).toBeVisible();
    await expect(list.getByText("Faixa Dois")).toBeVisible();
  });

  test("BUG v0.4: tema digitado SEM Enter é salvo ao clicar em Salvar e a busca encontra", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);

    await page.getByText("sem_tags", { exact: true }).first().click();
    const panel = page.getByLabel("Painel de letra");
    await panel.getByRole("button", { name: "Editar" }).click();

    // digita o tema e clica DIRETO em Salvar, sem Enter
    await panel.getByPlaceholder("Adicionar tema").fill("peregrinação");
    await panel.getByRole("button", { name: "Salvar no arquivo" }).click();
    await expect(
      page.getByText("Alterações salvas em sem_tags.mp3."),
    ).toBeVisible();

    // o tema virou chip na ficha da música
    await expect(
      panel.getByRole("button", { name: "Tema: peregrinação" }),
    ).toBeVisible();

    // buscar pelo tema encontra a música
    const search = page.getByPlaceholder("Um pedaço da letra, o nome ou quem canta");
    await search.fill("peregrinação");
    await expect(page.getByText(/^1 música\s+encontrada$/)).toBeVisible();
    await expect(
      page.getByRole("option").filter({ hasText: "sem_tags" }),
    ).toBeVisible();
    expect(errors).toEqual([]);
  });

  /*
    V10.11 — ENTER NO CAMPO DE TEMA SALVA O FORMULÁRIO INTEIRO.

    Relato dos beta testers: a pessoa digita um tema e sai usando o aplicativo,
    sem clicar em "Salvar no arquivo" — e perde o que digitou. A alternativa
    "Enter salva só o tema" foi recusada pelo dono: meia tela salvando sozinha é
    pior que nenhuma, e quem corrigiu o título junto ficaria com o tema gravado e
    o título perdido.

    V11.1 — E ENTER NÃO FECHA MAIS O EDITOR. Segundo relato de campo: *"não
    gostei... pq ele salva e fecha a parte de edição da música, acho que tem
    que manter"*. O botão "Salvar no arquivo" continua fechando, como sempre
    fez — só o Enter mudou.
  */
  test("V10.11/V11.1: Enter no campo de tema grava a ficha inteira e deixa o editor aberto", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);

    await page.getByText("sem_tags", { exact: true }).first().click();
    const panel = page.getByLabel("Painel de letra");
    await panel.getByRole("button", { name: "Editar" }).click();

    // a pessoa corrige o título E digita um tema — as duas coisas na mesma tela
    await panel.getByLabel("Título").fill("Canção do Enter");
    const temaInput = panel.getByPlaceholder("Adicionar tema");
    await temaInput.fill("romaria");
    // a dica aparece no segundo em que a pergunta existe
    await expect(
      panel.getByText("Enter confirma este tema e salva a ficha inteira no arquivo."),
    ).toBeVisible();
    await temaInput.press("Enter");

    // uma gravação só, e o toast é o mesmo do botão
    await expect(
      page.getByText("Alterações salvas em sem_tags.mp3."),
    ).toBeVisible();
    // MAS o editor continua ABERTO: o campo de Título ainda está na tela
    await expect(panel.getByLabel("Título")).toHaveCount(1);
    await expect(panel.getByLabel("Título")).toHaveValue("Canção do Enter");
    // e o chip novo já está lá, com o campo de digitar limpo para o próximo
    await expect(
      panel.getByRole("button", { name: "Remover tema romaria" }),
    ).toBeVisible();
    await expect(temaInput).toHaveValue("");

    // fecha clicando no botão de sempre, e SÓ ENTÃO os dados aparecem fora da edição
    await panel.getByRole("button", { name: "Salvar no arquivo" }).click();
    await expect(panel.getByLabel("Título")).toHaveCount(0);
    await expect(panel.getByText("Canção do Enter")).toBeVisible();
    await expect(
      panel.getByRole("button", { name: "Tema: romaria" }),
    ).toBeVisible();

    const search = page.getByPlaceholder("Um pedaço da letra, o nome ou quem canta");
    await search.fill("romaria");
    await expect(page.getByText(/^1 música\s+encontrada$/)).toBeVisible();
    expect(errors).toEqual([]);
  });

  /*
    V10.11 — 20, 40 TEMAS SEM QUEBRAR A TELA (na linha da lista e no cabeçalho
    da ficha, onde o espaço é apertado).

    Os beta testers pediram um limite de 10 temas por música; o dono recusou o
    limite (tema é o vocabulário da própria pessoa) e mandou o layout aguentar.
    Aparecem os 3 primeiros e um "+N" — 3 é quantos chips de largura MEDIANA
    cabem numa linha do container mais estreito, os 240 px da coluna de texto do
    painel de 380 px.

    V11.1 — E NO FORMULÁRIO DE EDIÇÃO, NÃO HÁ "+N": segundo relato de campo,
    *"nessa tela de editar tem que dar pra ver todas as tags já que na
    biblioteca só dá pra ver algumas e o +N"*. Os 12 chips aparecem inteiros,
    quebrando em linhas.
  */
  test("V10.11/V11.1: 12 temas viram 3 chips e um '+9' no cabeçalho; TODOS no formulário", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);

    const MUITOS = [
      "água", "esperança", "fé", "peregrinação", "advento", "louvor",
      "comunhão", "paz", "misericórdia", "cura", "natal", "páscoa",
    ].join("; ");
    await page.evaluate(async (temas) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const mock = (window as any).__CANCIONEIRO_MOCK__;
      const songs = await mock.listSongs();
      const alvo = songs.find(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (s: any) => s.title === "Coração Sertanejo",
      );
      await mock.writeTags(alvo.id, alvo.title, alvo.artist, null, temas);
    }, MUITOS);
    await page.reload();

    // na LINHA da lista o "+9" é marca, e não botão: a altura da linha é
    // calculada pela virtualização, e expandir ali cobriria a linha de baixo
    const linha = page
      .getByRole("option")
      .filter({ hasText: "Coração Sertanejo" });
    await expect(linha.getByTestId("tema-chip")).toHaveCount(3);
    await expect(linha.getByTestId("tema-mais")).toHaveText("+9");

    // no CABEÇALHO DA FICHA ele abre, como sempre
    await page.getByText("Coração Sertanejo").first().click();
    const panel = page.getByLabel("Painel de letra");
    await expect(panel.getByTestId("tema-chip")).toHaveCount(3);
    await panel.getByRole("button", { name: "Mostrar os outros 9 temas" }).click();
    await expect(panel.getByTestId("tema-chip")).toHaveCount(12);
    await panel.getByRole("button", { name: "mostrar menos" }).click();
    await expect(panel.getByTestId("tema-chip")).toHaveCount(3);

    // e no FORMULÁRIO os 12 aparecem inteiros — sem "+N" nenhum
    await panel.getByRole("button", { name: "Editar" }).click();
    await expect(panel.getByTestId("tema-chip-editavel")).toHaveCount(12);
    await expect(panel.getByTestId("tema-mais-editavel")).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("filtro de pasta ativo: tema salvo em música de OUTRA pasta só aparece na busca ao limpar o filtro (×)", async ({
    page,
  }) => {
    await resetApp(page);
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__CANCIONEIRO_MOCK__._seedFolderTree();
    });
    await page.reload();

    // seleciona a música da pasta 2/ e SÓ DEPOIS filtra pela pasta 1/
    await page.getByText("Faixa Dois").first().click();
    await page.getByRole("button", { name: "Abrir pasta acervo" }).click();
    await page.getByRole("button", { name: "Pasta 1", exact: true }).click();
    const panel = page.getByLabel("Painel de letra");
    // a seleção sobrevive ao filtro: o painel continua na Faixa Dois
    await expect(panel.getByText("Faixa Dois")).toBeVisible();

    // salva um tema (sem Enter) na música da OUTRA pasta
    await panel.getByRole("button", { name: "Editar" }).click();
    await panel.getByPlaceholder("Adicionar tema").fill("advento");
    await panel.getByRole("button", { name: "Salvar no arquivo" }).click();
    await expect(page.getByText("Alterações salvas em b.mp3.")).toBeVisible();

    // com o filtro da pasta 1/ ativo, a busca pelo tema NÃO mostra a música;
    // a UI deixa claro o porquê: o chip 📁 1 segue visível sobre o empty state
    const search = page.getByPlaceholder("Um pedaço da letra, o nome ou quem canta");
    await search.fill("advento");
    await expect(
      page.getByText('Nenhuma música encontrada para "advento".'),
    ).toBeVisible();
    const chip = page.getByRole("button", { name: "Remover filtro de pasta" });
    await expect(chip).toContainText("📁 1");

    // limpar o filtro no × do chip revela a música na busca pelo tema
    await chip.click();
    await expect(page.getByText(/^1 música\s+encontrada$/)).toBeVisible();
    await expect(
      page.getByRole("option").filter({ hasText: "Faixa Dois" }),
    ).toBeVisible();
  });
});

test.describe("V5 — Completar dados em lote (F13)", () => {
  test("varrer a biblioteca: o que só preenche grava sozinho, o resto se confere um por um", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);
    // com_letra completa fica de fora: sem_letra (MÉDIA) e sem_tags (BAIXA)
    expect(await page.getByText("Sem letra", { exact: true }).count()).toBe(2);

    // "Toda a biblioteca" = prefixo vazio
    await dispararCuradoria(page);

    /*
      V15 — o nome do arquivo para a música SEM etiqueta só preenche o que
      estava vazio: é gravado sozinho, e o aviso diz o que mudou. A letra em
      MÉDIA trocaria nada e preencheria algo, mas não é certeza: ela espera.
    */
    await expect(
      page.getByText("1 música teve título ou artista corrigido. A biblioteca já está atualizada."),
    ).toBeVisible();
    const conferir = page.getByRole("dialog", { name: "Conferir sugestões" });
    await expect(conferir.getByText(/^Falta\s+1\s+para conferir$/)).toBeVisible();
    await expect(conferir.getByRole("heading", { level: 2 })).toContainText("Instrumental Sem Letra");
    await expect(conferir.getByText("LRCLIB.")).toBeVisible();
    await expect(conferir.getByRole("region", { name: "Como ficaria" })).toContainText(LETRA_TRECHO);

    await conferir.getByRole("button", { name: "Usar o novo", exact: true }).click();

    // PRD V8: o aviso final diz o que MUDOU, nunca uma tarefa a fazer
    await expect(
      page.getByText("1 música ganhou letra. A biblioteca já está atualizada."),
    ).toBeVisible();
    await expect(conferir.getByRole("heading", { name: "Pronto! Você conferiu todas." })).toBeVisible();
    await expect(conferir.getByText(/foi completada sozinha/)).toBeVisible();
    await conferir.getByRole("button", { name: "Ir ouvir música" }).click();
    // e NÃO existe popup nenhum pedindo reindexação ou reinício
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // a música ganhou letra: só a sem_tags continua com o badge
    expect(await page.getByText("Sem letra", { exact: true }).count()).toBe(1);
    await page.getByText("Instrumental Sem Letra").first().click();
    await expect(
      page.getByLabel("Painel de letra").getByText(LETRA_TRECHO),
    ).toBeVisible();
    expect(errors).toEqual([]);
  });

  /*
    V10.7 — o cabeçalho do grupo de falhas dizia o CONTRÁRIO do que aconteceu.

    Relato de campo: 7 músicas falharam ao GRAVAR — todas com proposta e selo
    MÉDIA na tela, portanto consultadas com sucesso — e o cabeçalho anunciou
    "7 músicas não puderam ser consultadas". Num produto sem ninguém a quem
    perguntar, o cabeçalho é a explicação inteira.

    Aqui a varredura acha as duas propostas, e o arquivo de uma delas sai do
    lugar ANTES do clique (pen drive arrancado, pasta sincronizada com a nuvem
    mexendo no arquivo): a consulta funcionou, a gravação é que foi recusada. A
    tela fica com as duas metades do mesmo clique, no mesmo vocabulário.
  */
  test("gravação recusada: o motivo fica na sugestão, e ela continua esperando em Organizar", async ({
    page,
  }) => {
    await resetApp(page);
    await addMockFolder(page);
    await dispararCuradoria(page);

    const conferir = page.getByRole("dialog", { name: "Conferir sugestões" });
    await expect(conferir.getByText(/^Falta\s+1\s+para conferir$/)).toBeVisible();

    // o arquivo sai do lugar DEPOIS da varredura (pen drive arrancado, pasta
    // sincronizada com a nuvem): a consulta funcionou, a gravação é recusada
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__CANCIONEIRO_MOCK__._removeFileFromDisk(
        "/musicas/mock/sem_letra.mp3",
      );
    });
    await conferir.getByRole("button", { name: "Usar o novo", exact: true }).click();

    // o motivo é por ARQUIVO, e mora na própria sugestão — que continua na tela
    await expect(conferir.getByRole("alert")).toHaveText(
      "Não deu para gravar: arquivo não encontrado: /musicas/mock/sem_letra.mp3",
    );
    await expect(conferir.getByText(/^Falta\s+1\s+para conferir$/)).toBeVisible();

    /*
      V10.9 → V15 — o relato de campo era "não sei quais são as duas outras
      músicas… pq fechei a tela em seguida". Agora sair NÃO joga a lista fora:
      ela continua esperando em Organizar, com o motivo junto.
    */
    await conferir.getByRole("button", { name: "Voltar", exact: true }).click();
    await expect(conferir).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Esperando sua decisão" })).toBeVisible();
    await page.getByRole("button", { name: "Conferir agora" }).click();
    await expect(conferir.getByRole("alert")).toContainText("arquivo não encontrado");
  });

  test("progresso determinado, segundo plano e reabrir pelo indicador", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);
    // varredura lenta o bastante para a barra e o segundo plano existirem
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__CANCIONEIRO_MOCK__._enrichDelayMs = 1500;
    });

    await dispararCuradoria(page);

    const dialog = page.getByRole("dialog", { name: "Completar dados" });
    // barra determinada com "n de total" (2 músicas incompletas)
    // V10 — o caminho único olha TODAS as músicas disponíveis da pasta (3),
    // e não só as incompletas: é assim que etiqueta errada aparece
    await expect(dialog.getByText("Buscando dados… 0 de 3")).toBeVisible();
    await expect(dialog.getByRole("progressbar")).toHaveAttribute(
      "aria-valuemax",
      "3",
    );
    // com uma varredura rodando, disparar outra fica bloqueado
    await expect(
      page.getByRole("button", { name: "Completar agora" }),
    ).toBeDisabled();

    // some da frente sem cancelar: o app continua usável
    await dialog
      .getByRole("button", { name: "Deixar rodando em segundo plano" })
      .click();
    await expect(dialog).toHaveCount(0);
    // V15 — o cartão de Organizar mostra em que pé está, e a volta é pelo topo
    await expect(page.getByRole("button", { name: "Acompanhar a busca" })).toBeVisible();
    await page.getByRole("button", { name: /^Voltar/ }).click();
    const indicador = page.getByRole("button", { name: /Buscando dados/ });
    await expect(indicador).toBeVisible();
    // o indicador da lateral traz contagem E etapa do funil (V8/F18)
    await expect(indicador).toContainText(/de 3/);
    await expect(indicador).toContainText(/procurando no LRCLIB|preparando/);

    // a pessoa volta ao dia a dia enquanto a busca roda
    await page.getByRole("button", { name: /^Todas as músicas/ }).click();

    // busca (atalho global) responde durante a varredura em segundo plano
    await page.keyboard.press("/");
    const search = page.getByPlaceholder("Um pedaço da letra, o nome ou quem canta");
    await expect(search).toBeFocused();
    await search.fill(LETRA_TRECHO);
    await expect(page.getByText(/^1 música\s+encontrada$/)).toBeVisible();
    await search.fill("");

    // ao terminar, o que só preenche já foi gravado; o toast avisa o que
    // sobrou para decidir e o indicador vira o convite à conferência
    await expect(
      page.getByText("1 sugestão espera a sua decisão — veja em Organizar."),
    ).toBeVisible({ timeout: 15000 });
    await page.getByRole("button", { name: "Conferir 1 sugestão" }).click();
    await expect(
      page.getByRole("dialog", { name: "Conferir sugestões" }).getByText(/^Falta\s+1\s+para conferir$/),
    ).toBeVisible();
    expect(errors).toEqual([]);
  });

  // M4: "Cancelar" só soltava a guarda de corrida — a varredura zumbi seguia
  // emitindo e a barra da varredura SEGUINTE começava com os números dela.
  test("Cancelar encerra a varredura de verdade e a seguinte começa limpa", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__CANCIONEIRO_MOCK__._enrichDelayMs = 1500;
    });

    await page.getByRole("button", { name: "Organizar minhas músicas" }).click();
    const abrir = page.getByRole("button", { name: "Completar agora" });
    await abrir.click();
    const dialog = page.getByRole("dialog", { name: "Completar dados" });
    // V10 — o caminho único olha TODAS as músicas disponíveis da pasta (3),
    // e não só as incompletas: é assim que etiqueta errada aparece
    await expect(dialog.getByText("Buscando dados… 0 de 3")).toBeVisible();

    await dialog.getByRole("button", { name: "Cancelar" }).click();
    await expect(dialog).toHaveCount(0);
    // nem overlay nem indicador de segundo plano: a varredura acabou
    await expect(page.getByRole("button", { name: /Buscando dados/ })).toHaveCount(0);
    // o invoke ainda está respondendo: começar outra agora sobreporia as duas
    await expect(abrir).toBeDisabled();
    // MÉDIO-14: o motivo é TEXTO na tela (botão desabilitado não recebe foco,
    // e `title` não é anunciado de forma confiável)
    await expect(
      page.getByText(
        "Terminando de encerrar a busca anterior — aguarde alguns segundos.",
      ),
    ).toBeVisible();

    // quando o invoke enfim responde, o botão volta e a varredura recomeça do zero
    await expect(abrir).toBeEnabled({ timeout: 15000 });
    await abrir.click();
    // V10 — o caminho único olha TODAS as músicas disponíveis da pasta (3),
    // e não só as incompletas: é assim que etiqueta errada aparece
    await expect(dialog.getByText("Buscando dados… 0 de 3")).toBeVisible();
    await expect(dialog.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "0",
    );
    expect(errors).toEqual([]);
  });
});

test.describe("V5 — Aviso de transcrição automática (F14)", () => {
  const AVISO = "Letra transcrita automaticamente do áudio — pode conter erros.";

  test("aviso aparece na letra transcrita e some ao salvar uma letra revisada", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);

    // a curadoria marcou o arquivo como transcrito (TXXX:LETRA_ORIGEM)
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__CANCIONEIRO_MOCK__._markAsTranscribed(
        "/musicas/mock/com_letra.mp3",
      );
    });
    await page.reload();

    const panel = page.getByLabel("Painel de letra");
    await page.getByText("Coração Sertanejo").first().click();
    await expect(panel.getByTestId("lyrics-body")).toBeVisible();
    await expect(panel.getByTestId("lyrics-origem")).toHaveText(AVISO);

    // música oficial (sem marca) não carrega ressalva alguma
    await page.getByText("Instrumental Sem Letra").first().click();
    await expect(panel.getByTestId("lyrics-origem")).toHaveCount(0);

    // revisar a letra à mão derruba o aviso na hora, sem reiniciar o app
    await page.getByText("Coração Sertanejo").first().click();
    await expect(panel.getByTestId("lyrics-origem")).toBeVisible();
    await panel.getByRole("button", { name: "Editar" }).click();
    await panel
      .getByRole("textbox", { name: "Letra", exact: true })
      .fill("Letra conferida à mão");
    await panel.getByRole("button", { name: "Salvar no arquivo" }).click();
    await expect(
      page.getByText("Alterações salvas em com_letra.mp3."),
    ).toBeVisible();

    await expect(panel.getByTestId("lyrics-body")).toHaveText(
      "Letra conferida à mão",
    );
    await expect(panel.getByTestId("lyrics-origem")).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

/**
 * V8/F18 — o funil dentro do app, Fase 1. A varredura em lote saiu do ✎ da
 * árvore de pastas e virou uma seção própria em Configurações, fora do caminho
 * do dia a dia. Estes testes cobrem o caminho inteiro de quem cura: escolher a
 * pasta, entender o que vai acontecer, disparar, acompanhar e conferir.
 */
test.describe("V8 — O funil dentro do app (F18)", () => {
  test("o ✎ saiu da lateral e a curadoria mora em Configurações, já na pasta selecionada", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__CANCIONEIRO_MOCK__._seedFolderTree();
    });
    await page.reload();
    await expect(
      page.getByRole("button", { name: "Pasta acervo", exact: true }),
    ).toBeVisible();

    // a lateral voltou a ser só navegação
    await expect(
      page.getByRole("button", { name: /Completar dados/ }),
    ).toHaveCount(0);

    // quem estava olhando a subpasta "1" não precisa procurá-la de novo
    await page.getByRole("button", { name: "Abrir pasta acervo" }).click();
    await page.getByRole("button", { name: "Pasta 1" }).click();
    await page.getByRole("button", { name: "Organizar minhas músicas" }).click();
    await expect(page.getByLabel("Pasta a curar")).toHaveValue("/acervo/1");

    // e o que vai acontecer está explicado ANTES de qualquer clique: a
    // promessa à vista, e o passo a passo em "Como funciona"
    const secao = page.getByTestId("curadoria");
    await expect(secao.getByText(/é preenchido sozinho/)).toBeVisible();
    await expect(secao.getByText(/a gente pergunta antes/)).toBeVisible();
    await secao.getByText("Como funciona").click();
    await expect(secao.getByText(/LRCLIB/).first()).toBeVisible();
    // V10 — o texto que negava a etapa 5 deixou de ser verdade: ela existe, e
    // é oferecida no FIM, quando o app já sabe quantas músicas sobraram
    await expect(
      secao.getByText(/Escrever a letra ouvindo o áudio é oferecido no fim/),
    ).toBeVisible();
    expect(errors).toEqual([]);
  });

  // V10 — o Vagalume SAIU do produto (DECISIONS #110). A etapa 4 é o
  // `lyrics.ovh`, que não pede chave: **nenhuma etapa do funil pede credencial
  // de quem usa**, e o campo de chave desapareceu da tela. Era o último
  // pedágio de configuração do produto.
  test("a etapa 4 roda sem chave nenhuma, e a tela não pede credencial", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);

    // A régua desta fonte é estrita: ela não tem duração e não devolve nome,
    // então só é consultada com título E artista REAIS para conferir. Então a
    // música que chega lá é uma de tags boas que o LRCLIB não conhece.
    const panel = page.getByLabel("Painel de letra");
    await page.getByText("sem_tags", { exact: true }).first().click();
    await panel.getByRole("button", { name: "Editar" }).click();
    await panel.getByLabel("Título").fill("Ponto de Oxum");
    await panel.getByLabel("Artista").fill("Grupo Fixture");
    await panel.getByRole("button", { name: "Salvar no arquivo" }).click();
    await expect(page.getByText("Alterações salvas em sem_tags.mp3.")).toBeVisible();

    await page.getByRole("button", { name: "Organizar minhas músicas" }).click();
    const secao = page.getByTestId("curadoria");
    await secao.getByText("Como funciona").click();
    // nenhum campo de credencial, e nenhuma palavra sobre chave
    await expect(page.getByLabel(/Chave do Vagalume/i)).toHaveCount(0);
    await expect(secao).not.toContainText("chave");
    await expect(secao).not.toContainText("Vagalume");
    // a etapa 4 está na lista mesmo assim — ela não depende de nada — e a
    // lista diz a fraqueza dela
    await expect(secao.getByText(/Procurando no lyrics\.ovh/)).toBeVisible();
    await expect(
      secao.getByText(/ele não diz de que música é a letra/),
    ).toBeVisible();

    await page.getByRole("button", { name: "Completar agora" }).click();
    const dialog = await irAteASugestao(page, "lyrics.ovh.");
    // este caminho NUNCA propõe nome novo (DECISIONS #63): a letra é a
    // mudança inteira
    await expect(dialog.getByRole("heading", { level: 2 })).toHaveText("Ponto de Oxum — Grupo Fixture");
    await expect(dialog.getByRole("region", { name: "Como ficaria" })).toContainText(/Nome da música\s*igual/);

    // A RESSALVA, à vista e antes do clique: esta fonte não diz a que música a
    // letra pertence, e é a única cujo casamento o programa não confere
    await expect(
      dialog.getByText(/este site não diz a que música a letra pertence/),
    ).toBeVisible();
    // e ela não impede nada: quem leu a letra pode usá-la
    await expect(dialog.getByRole("button", { name: "Usar o novo", exact: true })).toBeEnabled();
    expect(errors).toEqual([]);
  });

  // A régua estrita: sem título E artista REAIS não há o que conferir, e
  // chutar pelo nome do arquivo é como se grava "Ponto de Ogum" dentro de
  // "Ponto de Oxum" (DECISIONS #63).
  test("sem etiqueta de artista, a etapa 4 não é consultada", async ({ page }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);

    await page.getByRole("button", { name: "Organizar minhas músicas" }).click();
    await page.getByRole("button", { name: "Completar agora" }).click();

    const dialog = page.getByRole("dialog", { name: "Conferir sugestões" });
    // o palpite de nome de arquivo só preenchia: foi gravado sozinho
    await expect(page.getByText(/1 música teve título ou artista corrigido/)).toBeVisible();
    await expect(dialog.getByText(/^Falta\s+1\s+para conferir$/)).toBeVisible();
    await expect(dialog.getByText("lyrics.ovh.")).toHaveCount(0);
    // e ninguém recebe ressalva que não se aplica: aviso em toda sugestão
    // ensina a ignorar todos
    await expect(
      dialog.getByText(/este site não diz a que música a letra pertence/),
    ).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  // ~3% de cobertura no acervo real: este é o desfecho MAIS COMUM.
  test("nada encontrado não lê como fracasso nem como 'sua pasta está completa'", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);

    // deixa a instrumental completa e a sem_tags sem nada a propor
    await page.getByText("Instrumental Sem Letra").first().click();
    const panel = page.getByLabel("Painel de letra");
    await panel.getByRole("button", { name: "Editar" }).click();
    await panel.getByLabel("Letra", { exact: true }).fill("Letra já conferida");
    await panel.getByRole("button", { name: "Salvar no arquivo" }).click();
    await expect(page.getByText("Alterações salvas em sem_letra.mp3.")).toBeVisible();

    await page.getByText("sem_tags", { exact: true }).first().click();
    await panel.getByRole("button", { name: "Editar" }).click();
    await panel.getByLabel("Título").fill("sem tags");
    // V10 — a letra também: sem ela esta música SOBRA para a etapa 5, e o fim
    // da varredura passa a ser uma pergunta em vez de um desfecho vazio
    await panel.getByLabel("Letra", { exact: true }).fill("Letra já conferida");
    await panel.getByRole("button", { name: "Salvar no arquivo" }).click();
    await expect(page.getByText("Alterações salvas em sem_tags.mp3.")).toBeVisible();

    await dispararCuradoria(page);
    const dialog = page.getByRole("dialog", { name: "Conferir sugestões" });
    // .last(): a mesma frase também vai para a região viva (sr-only) que
    // anuncia o fim da busca — o parágrafo visível é o segundo
    const aviso = dialog
      .getByText(/Conferimos as 3 músicas desta pasta/)
      .last();
    await expect(aviso).toBeVisible();
    // o passe de redução da V9 cortou a terceira frase (a que mandava a pessoa
    // para uma ferramenta de terminal que ela não tem), e manteve a que
    // responde à pergunta do momento: "então está pronto?" (DECISIONS #60)
    await expect(aviso).toContainText("não significa pasta completa");
    expect(errors).toEqual([]);
  });

  // QA MÉDIO-11 — sem nenhuma pasta adicionada, a tela afirmava "nenhuma
  // música desta pasta está sem título, artista ou letra": descrevia ZERO
  // músicas como completas. Sem música não há completude a declarar — há uma
  // pasta a somar, e é isso que o texto tem de dizer.
  test("biblioteca vazia: o disparo fica bloqueado dizendo o que fazer, sem fingir completude", async ({
    page,
  }) => {
    await resetApp(page);
    await page.getByRole("button", { name: "Organizar minhas músicas" }).click();
    const secao = page.getByTestId("curadoria");
    await expect(secao.getByText(/Não há nenhuma música nesta pasta/)).toBeVisible();
    await expect(secao.getByText(/Adicione uma pasta/)).toBeVisible();
    // MÉDIO-14: o motivo do bloqueio é texto na tela, não `title=`
    await expect(
      secao.getByText("Não há música nesta pasta para procurar."),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Completar agora" }),
    ).toBeDisabled();
  });

  /**
   * QA CRÍTICO-1, agora pelo avesso.
   *
   * O defeito era: a varredura achava letra para uma música que JÁ TINHA letra
   * (uma transcrição corrigida à mão), a linha chegava pré-marcada por ser
   * ALTA, e um clique em "Aplicar selecionadas" destruía o trabalho. A V9
   * respondeu com um consentimento separado — que continua de pé no editor.
   *
   * A V10 fecha a porta antes dela: com o caminho único, o portão de
   * completude virou o guarda das etapas de LETRA (DECISIONS #102), e elas não
   * rodam para quem já tem letra. O lote perdeu a rota que destruía a
   * transcrição corrigida à mão — não por uma trava a mais, mas porque a
   * consulta não acontece.
   *
   * É garantia melhor que a anterior, e é ela que este teste guarda: se
   * alguém reabrir aquela consulta, a linha de substituição volta a aparecer
   * aqui e o teste cai.
   */
  test("a varredura nunca mais oferece trocar uma letra que já existe", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);

    // a curadoria transcreveu a letra desta música, e alguém a corrigiu à mão
    const panel = page.getByLabel("Painel de letra");
    await page.getByText("Coração Sertanejo").first().click();
    await panel.getByRole("button", { name: "Editar" }).click();
    await panel.getByLabel("Letra", { exact: true }).fill("Letra conferida à mão");
    // e a etiqueta de artista some: no desenho antigo era isto que a devolvia
    // à varredura com uma proposta de letra por cima
    await panel.getByLabel("Artista").fill("");
    await panel.getByRole("button", { name: "Salvar no arquivo" }).click();
    await expect(page.getByText("Alterações salvas em com_letra.mp3.")).toBeVisible();
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__CANCIONEIRO_MOCK__._markAsTranscribed(
        "/musicas/mock/com_letra.mp3",
      );
    });
    await page.reload();

    await dispararCuradoria(page);
    const dialog = page.getByRole("dialog", { name: "Conferir sugestões" });

    // nenhuma sugestão oferece letra para ela, e portanto não há consentimento
    // a pedir: a letra escrita à mão nunca esteve em risco. Passa por TODAS,
    // usando o novo em cada uma — e nenhuma encosta na letra.
    for (let i = 0; i < 10; i++) {
      await expect(dialog.getByText(/Já tem letra, escrita ouvindo o áudio/)).toHaveCount(0);
      await expect(dialog.getByRole("button", { name: "Trocar a letra pela nova" })).toHaveCount(0);
      const usar = dialog.getByRole("button", { name: "Usar o novo", exact: true });
      if ((await usar.count()) === 0) break;
      await usar.click();
    }
    await dialog.getByRole("button", { name: "Ir ouvir música" }).click();

    // a letra escrita à mão continua no arquivo, letra por letra
    await page.getByText("Coração Sertanejo").first().click();
    await expect(
      page.getByLabel("Painel de letra").getByTestId("lyrics-body"),
    ).toHaveText("Letra conferida à mão");
    // ...e a marca de procedência dela também: gravar título não mexe na letra
    await expect(
      page.getByLabel("Painel de letra").getByTestId("lyrics-origem"),
    ).toContainText("pode conter erros");
    expect(errors).toEqual([]);
  });
});


test.describe("V9/V10 — o acessório do som e o conflito (F18 fases 2 e 3)", () => {
  // O caminho inteiro, pela porta que a pessoa usa: baixar o acessório em
  // Configurações e resolver a divergência que só ele acha. É o caso real que
  // criou a etapa 2 — etiqueta certa na aparência, música errada no arquivo.
  //
  // V10 — não há mais um modo a ligar (DECISIONS #102): o acessório entra no
  // caminho ÚNICO, e a música que "parece completa" passa a ser olhada por
  // ele. Era esse o recurso que dependia de a pessoa adivinhar que existia.
  test("baixar o acessório põe o som no caminho único, que acha a etiqueta errada", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);

    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const mock = (window as any).__CANCIONEIRO_MOCK__;
      // o download precisa durar o bastante para a barra existir na tela
      mock._acessorio.atrasoMs = 150;
      // o que o som responde sobre este arquivo: outra música, outro artista
      mock._ensinarSom("/musicas/mock/com_letra.mp3", {
        titulo: "Viver Feliz",
        artista: "Nilson Chaves",
        confianca: "alta",
      });
    });

    await page.getByRole("button", { name: "Organizar minhas músicas" }).click();
    const secao = page.getByTestId("curadoria");
    const bloco = page.getByRole("region", { name: "Reconhecer a música pelo som" });

    // a tela diz o que vai baixar, quanto ocupa, quanto TEMPO leva e de onde
    // vem — ANTES do clique (regra 1 do PRD V9 + DECISIONS #106)
    await expect(
      bloco.getByText(/É preciso baixar um programa de 5,3 MB, uma vez só/),
    ).toBeVisible();
    await expect(bloco.getByText(/O download leva/)).toBeVisible();
    await expect(bloco.getByText(/acessorios-v1/)).toBeVisible();
    // e a etapa do som ainda não está no funil: listá-la seria prometer
    // trabalho que não vai acontecer (DECISIONS #101)
    await expect(secao.getByText(/Reconhecendo pelo som/)).toHaveCount(0);

    // nada baixou sozinho: só depois do clique
    await bloco.getByRole("button", { name: /^Baixar \(/ }).click();
    await expect(bloco.getByText(/^Baixando…/)).toBeVisible();
    await expect(
      bloco.getByText("Pronto. Não é preciso baixar de novo."),
    ).toBeVisible();
    // baixou uma vez, não pergunta de novo
    await expect(bloco.getByRole("button", { name: /Baixar/ })).toHaveCount(0);

    // com o acessório, a etapa 2 entra no funil — e no caminho ÚNICO
    await secao.getByText("Como funciona").click();
    await expect(secao.getByText(/Reconhecendo pelo som/)).toBeVisible();
    await page.getByRole("button", { name: "Completar agora" }).click();

    // o conflito nunca é gravado sozinho: duas fontes discordando é decisão
    const dialog = await irAteASugestao(page, /reconheceu a gravação pelo som/);
    // os dois lados, campo a campo: como está hoje e o que o som disse
    await expect(dialog.getByRole("region", { name: "Como está hoje" })).toContainText("Coração Sertanejo");
    await expect(dialog.getByRole("region", { name: "Como ficaria" })).toContainText("Viver Feliz");
    await expect(dialog.getByRole("region", { name: "Como ficaria" })).toContainText("Nilson Chaves");
    // e a confiança diz SOBRE O QUE ela fala: a gravação, não a etiqueta
    await expect(dialog.getByText("gravação reconhecida com confiança alta")).toBeVisible();
    await expect(dialog.getByText(/A confiança é sobre qual gravação é esta/)).toBeVisible();

    await dialog.getByRole("button", { name: "Usar o novo", exact: true }).click();
    await expect(
      page.getByText(
        "1 música teve título ou artista corrigido. A biblioteca já está atualizada.",
      ).last(),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Voltar", exact: true }).click();

    // e a música passou a se chamar o que o som disse
    await page.getByRole("button", { name: /^Voltar/ }).click();
    await expect(page.getByText("Viver Feliz").first()).toBeVisible();
    expect(errors).toEqual([]);
  });

  // Cancelar e falhar terminam os dois com o acessório ausente: a tela tem de
  // dizer QUAL dos dois aconteceu, sem adivinhação.
  test("o download é cancelável, e o cancelamento é dito como cancelamento", async ({
    page,
  }) => {
    await resetApp(page);
    await page.getByRole("button", { name: "Organizar minhas músicas" }).click();
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__CANCIONEIRO_MOCK__._acessorio.atrasoMs = 400;
    });
    const bloco = page.getByRole("region", { name: "Reconhecer a música pelo som" });
    await bloco.getByRole("button", { name: /^Baixar \(/ }).click();
    await bloco.getByRole("button", { name: "Parar" }).click();

    await expect(bloco.getByText("Download cancelado. Nada foi instalado.")).toBeVisible();
    // continua oferecendo, sem tratar o cancelamento como falha
    await expect(bloco.getByRole("button", { name: /^Baixar \(/ })).toBeVisible();
  });

  /**
   * V10.4 — SAIR DA TELA NÃO É CANCELAR (defeito de campo D1).
   *
   * *"Coloquei pra baixar o modelo novo e sai da pagina. o download parou e
   * tive que começar de novo."* — 1,5 GB perdidos por trocar de aba, sem
   * aviso. O PRD V9, regra 2, promete segundo plano com progresso visível; o
   * estado do download morava no componente, e o `App.tsx` desmonta esta tela
   * ao trocar de view.
   *
   * Só o E2E navega de verdade: os testes de unidade desmontam o componente à
   * mão, e é a lateral que a pessoa clica.
   */
  test("sair de Configurações e voltar reencontra o download em andamento", async ({
    page,
  }) => {
    await resetApp(page);
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__CANCIONEIRO_MOCK__._acessorio.atrasoMs = 400;
    });
    await page.getByRole("button", { name: "Organizar minhas músicas" }).click();
    const bloco = page.getByRole("region", { name: "Reconhecer a música pelo som" });
    await bloco.getByRole("button", { name: /^Baixar \(/ }).click();
    await expect(bloco.getByText(/^Baixando…/)).toBeVisible();

    // a pessoa vai ouvir música no meio do download, como o PRD promete
    await page.getByRole("button", { name: /^Voltar/ }).click();
    await expect(page.getByTestId("curadoria")).toHaveCount(0);
    await page.getByRole("button", { name: "Organizar minhas músicas" }).click();

    // o download está lá, com barra e com o caminho para parar
    await expect(bloco.getByText(/^Baixando…/)).toBeVisible();
    await expect(bloco.getByRole("button", { name: "Parar" })).toBeVisible();
    // e o botão que dispararia um SEGUNDO download do mesmo arquivo não está
    await expect(bloco.getByRole("button", { name: /^Baixar \(/ })).toHaveCount(0);

    // e ele termina: sair da tela não interrompeu nada
    await expect(
      bloco.getByText("Pronto. Não é preciso baixar de novo."),
    ).toBeVisible();
  });

  // A soma SHA-256 é a verificação que impede um download comprometido de
  // virar execução de código. Quando ela falha, a frase do backend é a
  // explicação inteira — e ela aparece como veio.
  test("soma que não confere: a frase do backend, e nada instalado", async ({
    page,
  }) => {
    await resetApp(page);
    await page.getByRole("button", { name: "Organizar minhas músicas" }).click();
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__CANCIONEIRO_MOCK__._acessorio.erro = "soma";
    });
    const bloco = page.getByRole("region", { name: "Reconhecer a música pelo som" });
    await bloco.getByRole("button", { name: /^Baixar \(/ }).click();

    await expect(
      bloco.getByText(/não confere com o esperado — foi descartado/),
    ).toBeVisible();
    await expect(bloco.getByRole("button", { name: /^Baixar \(/ })).toBeVisible();
    // e a etapa do som continua fora do funil: nada foi instalado
    await expect(
      page.getByTestId("curadoria")
        .getByText(/Reconhecendo pelo som/),
    ).toHaveCount(0);
  });

  /**
   * QA A2 — a varredura em que a etapa do som parou no meio.
   *
   * Uma falha do `fpcalc` desligava a etapa 2 pelo resto da varredura: a
   * pessoa via UMA linha vermelha, as outras sem nada, e concluía que o resto
   * tinha sido conferido. A varredura leva minutos, e a tela não pode dá-la
   * por concluída.
   *
   * O E2E cobre o caminho inteiro porque o contrato mudou de forma
   * (`enrich_folder_scan` devolve um objeto, não a lista): se o store voltar a
   * tratar a resposta como array, a revisão nem abre.
   */
  test("som que para no meio: a tela diz quantas ficaram sem resposta", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);

    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const mock = (window as any).__CANCIONEIRO_MOCK__;
      mock._acessorio.estado = "pronto";
      // o binário não SOBE nesta máquina: veredito, não defeito do arquivo
      mock._ensinarFalhaDoSom(
        "/musicas/mock/com_letra.mp3",
        "o programa que reconhece o som não conseguiu ser executado neste computador",
      );
    });

    await page.getByRole("button", { name: "Organizar minhas músicas" }).click();
    await page.getByRole("button", { name: "Completar agora" }).click();

    // V15 — as sugestões vêm primeiro; o desfecho da busca, no fim
    const dialog = page.getByRole("dialog", { name: "Conferir sugestões" });
    while ((await dialog.getByRole("button", { name: "Decidir depois" }).count()) > 0) {
      await dialog.getByRole("button", { name: "Decidir depois" }).click();
    }
    // o motivo, com as palavras do backend, junto da música que falhou
    await dialog.getByText("1 música não pôde ser procurada").click();
    await expect(
      dialog.getByText(/não conseguiu ser executado neste computador/),
    ).toBeVisible();
    // e o número — que é a razão de o campo novo existir. Duas das três
    // candidatas nunca chegaram a ser perguntadas.
    //
    // O aviso aparece DUAS vezes de propósito: na região viva (sr-only, para
    // quem ouve a tela) e como texto visível. O locator exclui a região viva
    // para provar que o texto está na tela, e não só no anúncio.
    const avisoVisivel = dialog
      .locator("p:not([role='status'])")
      .filter({ hasText: /2 músicas não chegaram a ser perguntadas/ });
    await expect(avisoVisivel).toBeVisible();
    await expect(avisoVisivel).toContainText(/Repita a busca/);
    // e quem ouve a tela recebe o mesmo desfecho, não um resumo otimista
    await expect(page.locator("p[role='status']")).toContainText(
      /2 músicas não chegaram a ser perguntadas/,
    );
    expect(errors).toEqual([]);
  });

  // O caminho normal não ganha aviso nenhum: zero é o caso comum, e um
  // "0 músicas ficaram sem resposta" em cada desfecho ensina a ignorar o
  // aviso justamente quando ele importar.
  test("varredura que roda inteira não menciona música nenhuma sem resposta", async ({
    page,
  }) => {
    await resetApp(page);
    await addMockFolder(page);
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const mock = (window as any).__CANCIONEIRO_MOCK__;
      mock._acessorio.estado = "pronto";
      mock._ensinarSom("/musicas/mock/com_letra.mp3", {
        titulo: "Viver Feliz",
        artista: "Nilson Chaves",
        confianca: "alta",
      });
    });

    await page.getByRole("button", { name: "Organizar minhas músicas" }).click();
    await page.getByRole("button", { name: "Completar agora" }).click();

    const dialog = await irAteASugestao(page, /reconheceu a gravação pelo som/);
    await expect(page.getByText(/chegaram a ser perguntadas/)).toHaveCount(0);
    await expect(dialog.getByText(/chegou a ser perguntada/)).toHaveCount(0);
  });
});

// ---------------------------------------------------------------------------
// V10 — a etapa 5: perguntada no FIM, e as horas que ela leva
// ---------------------------------------------------------------------------

test.describe("V10 — a etapa que resolve (F18 fase 3)", () => {
  /** Deixa o transcritor e o modelo prontos, e ensina o motor. */
  async function comTranscricao(page: Page) {
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const mock = (window as any).__CANCIONEIRO_MOCK__;
      mock._estadoDoAcessorio("whisper-cli", "pronto");
      mock._estadoDoAcessorio("modelo-de-transcricao-grande", "pronto");
      mock._ensinarTranscricao("/musicas/mock/sem_tags.mp3", {
        letra: "na beira do mar sagrado\nna beira do mar sagrado",
        refrao: "na beira do mar sagrado",
      });
    });
  }

  // O caminho inteiro: a varredura termina, sobra uma música sem letra, e a
  // pergunta é feita AGORA — com o número e o tempo desta máquina. Pergunta
  // feita quando pode ser respondida com informação.
  test("a pergunta do fim escreve a letra e a manda para a MESMA conferência", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);
    await comTranscricao(page);
    await dispararCuradoria(page);

    // a sugestão da letra em MÉDIA fica para depois: a pergunta é feita no FIM,
    // quando o app já sabe quantas sobraram e quanto tempo leva
    const conferir = page.getByRole("dialog", { name: "Conferir sugestões" });
    await conferir.getByRole("button", { name: "Decidir depois" }).click();
    await expect(conferir.getByText(/Sobrou 1 música sem letra/)).toBeVisible();
    await expect(conferir.getByText(/Escrever a letra ouvindo o áudio leva/)).toBeVisible();
    await conferir.getByRole("button", { name: "Começar agora" }).click();

    // a letra escrita entra na MESMA conferência, com o aviso de máquina — e,
    // por ser de máquina, nunca é gravada sozinha
    const dialog = await irAteASugestao(page, "Letra escrita pela máquina ouvindo o áudio — confira antes de aplicar.");
    await expect(dialog.getByText(/escreveu a letra ouvindo a música/)).toBeVisible();
    await expect(dialog.getByRole("region", { name: "Como ficaria" })).toContainText(
      "na beira do mar sagrado",
    );
    await dialog.getByRole("button", { name: "Usar o novo", exact: true }).click();
    await expect(page.getByText(/ganhou letra/).last()).toBeVisible();
    await dialog.getByRole("button", { name: "Voltar", exact: true }).click();
    await page.getByRole("button", { name: /^Voltar/ }).click();

    // o nome (gravado sozinho, antes) e a letra (gravada agora): a segunda
    // gravação usou o eco do arquivo já renomeado (QA A5, V10.6)
    await page.getByText("sem tags", { exact: true }).first().click();
    const panel = page.getByLabel("Painel de letra");
    await expect(panel.getByTestId("lyrics-body")).toContainText("na beira do mar sagrado");
    // e a letra fica marcada como de máquina: é o que faz o painel avisar
    await expect(panel.getByTestId("lyrics-origem")).toContainText("pode conter erros");
    expect(errors).toEqual([]);
  });

  // Sem os acessórios, a saída é o download — e para 180 MB a dispensa do
  // tempo acabou (DECISIONS #106).
  test("sem os acessórios, a pergunta do fim oferece o download com tamanho e tempo", async ({
    page,
  }) => {
    await resetApp(page);
    await addMockFolder(page);

    await page.getByRole("button", { name: "Organizar minhas músicas" }).click();
    // o modelo é DADO, não programa, e o bloco dele diz isso
    const bloco = page.getByRole("region", {
      name: /Entender o que é cantado/,
    });
    // 1,4 GB é o tamanho REAL do arquivo publicado (1.533.763.059 bytes). O
    // mock usava um arredondamento até o catálogo ganhar as somas de verdade —
    // e número inventado no mock é a mesma família das divergências da #88:
    // o E2E fixava um tamanho que a tela nunca mostraria.
    //
    // V10.5 — eram 181,3 MB enquanto o modelo pequeno era o oferecido. Com ele
    // fora do catálogo, o número passou de MB para GB, e a frase tem de
    // continuar legível: "um arquivo de 1462,7 MB" é um número que ninguém lê
    // como tamanho.
    await expect(
      bloco.getByText(/É preciso baixar um arquivo de 1,4 GB, uma vez só/),
    ).toBeVisible();
    // V10.4 — o tempo saiu de uma banda de referência que anunciava 26 minutos
    // para um download que levou 3 (defeito de campo D3). Com a referência
    // honesta, 1,5 GB são ~9 minutos; e enquanto o número for DECLARADO a
    // frase carrega a ressalva — o número medido desta máquina é que a
    // dispensa.
    await expect(
      bloco.getByText(
        /O download leva cerca de 9 minutos — mais se a sua internet estiver lenta/,
      ),
    ).toBeVisible();

    await page.getByRole("button", { name: "Completar agora" }).click();
    const dialog = page.getByRole("dialog", { name: "Conferir sugestões" });
    await dialog.getByRole("button", { name: "Decidir depois" }).click();
    await expect(dialog.getByText(/Sobrou 1 música sem letra/)).toBeVisible();
    // o programa (1.635.784 bytes) MAIS o modelo: 1,4 GB, e o mesmo "cerca de"
    await expect(dialog.getByText(/baixe 1,4 GB em "Organizar minhas músicas"/)).toBeVisible();
    // e não há o que começar: o trabalho não existe nesta máquina
    await expect(dialog.getByRole("button", { name: "Começar agora" })).toHaveCount(
      0,
    );
  });

  // Uma música leva MINUTOS: a barra tem de andar DENTRO dela, e o trabalho
  // tem de sair da frente sem parar (a lição da v0.8.1).
  test("a escrita das letras mostra progresso, vai para segundo plano e é cancelável", async ({
    page,
  }) => {
    await resetApp(page);
    await addMockFolder(page);
    await comTranscricao(page);
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__CANCIONEIRO_MOCK__._enrichDelayMs = 800;
    });

    await dispararCuradoria(page);
    const conferir = page.getByRole("dialog", { name: "Conferir sugestões" });
    await conferir.getByRole("button", { name: "Decidir depois" }).click({ timeout: 20000 });
    await conferir.getByRole("button", { name: "Começar agora" }).click();

    const dialog = page.getByRole("dialog", { name: "Completar dados" });
    await expect(dialog.getByText(/Escrevendo as letras… 0 de 1/)).toBeVisible();
    // o tempo que falta só aparece quando houver o que medir
    await expect(
      dialog.getByText("O tempo que falta aparece quando a primeira música terminar."),
    ).toBeVisible();

    // sai da frente sem parar: o app continua usável
    await dialog
      .getByRole("button", { name: "Deixar rodando em segundo plano" })
      .click();
    await expect(dialog).toHaveCount(0);
    await page.getByRole("button", { name: /^Voltar/ }).click();
    const search = page.getByPlaceholder("Um pedaço da letra, o nome ou quem canta");
    await search.fill(LETRA_TRECHO);
    await expect(page.getByText(/^1 música\s+encontrada$/)).toBeVisible();
  });

  // =========================================================================
  // V10.6 — o defeito de campo: aplicar fechava a caixa e a oferta ia com ela
  // =========================================================================
  //
  // Relato verbatim do dono do produto: *"Achei que eu poderia clicar em aplicar
  // e depois trabalhar nas transcrições, mas não aconteceu… Simplesmente fechou
  // a caixa e aplicou essas 28… Mas agora tenho que começar de novo pra chegar
  // na parte de transcrição de novo."*
  //
  // O que se perdia não era um clique: era a varredura inteira.
  test("decidir não fecha a conferência, e a transcrição continua ali (o caminho do relato)", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);
    await comTranscricao(page);
    await dispararCuradoria(page);

    // 1) USAR o novo na sugestão que sobrou
    const conferir = page.getByRole("dialog", { name: "Conferir sugestões" });
    await conferir.getByRole("button", { name: "Usar o novo", exact: true }).click();
    await expect(page.getByText(/A biblioteca já está atualizada/).last()).toBeVisible();

    // 2) a conferência CONTINUA, com o desfecho e a oferta intactos
    await expect(conferir.getByRole("heading", { name: "Pronto! Você conferiu todas." })).toBeVisible();
    await expect(conferir.getByText(/Sobrou 1 música sem letra/)).toBeVisible();

    // 3) e a transcrição roda daqui, sem varrer de novo
    await conferir.getByRole("button", { name: "Começar agora" }).click();
    await irAteASugestao(page, "Letra escrita pela máquina ouvindo o áudio — confira antes de aplicar.");
    expect(errors).toEqual([]);
  });

  /*
    V10.8 — O ARQUIVO QUE RECUSAVA TODA GRAVAÇÃO, E O DESFECHO QUE CONTA.

    Sete arquivos de um acervo real recusavam toda gravação de etiqueta: a
    etiqueta ID3v2 declarava terminar antes do primeiro quadro MPEG, e a
    biblioteca de etiquetas, que reexamina o formato pelo conteúdo ao gravar, não
    achava o áudio. As músicas saíam da curadoria PARA SEMPRE, porque toda
    tentativa falhava igual.

    O conserto acontece junto com a gravação que a pessoa pediu — sem pergunta e
    sem clique a mais, porque ela já decidiu gravar e "seu arquivo tem uma
    anomalia estrutural, posso corrigir 2 bytes?" é pergunta técnica para quem não
    tem a quem perguntar (DECISIONS #102). O que ela recebe é o DESFECHO, e é isso
    que este teste percorre até a tela.
  */
  test("o arquivo que recusava toda gravação grava — e o fim conta o que foi feito", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);
    // ensina ao mock que a etiqueta DESTE arquivo precisa ser normalizada (o
    // mock não tem leitor de MP3: a anomalia é ensinada)
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__CANCIONEIRO_MOCK__._marcarEtiquetaParaNormalizar(
        "/musicas/mock/sem_tags.mp3",
      );
    });
    await dispararCuradoria(page);

    // 1) GRAVOU: o nome do arquivo só preenchia, e foi gravado sozinho — sem
    //    nenhum "não pôde ser gravada" (dizer o contrário é a DECISIONS #139)
    await expect(page.getByText(/1 música teve título ou artista corrigido/)).toBeVisible();
    const conferir = page.getByRole("dialog", { name: "Conferir sugestões" });
    await conferir.getByRole("button", { name: "Decidir depois" }).click();
    await expect(conferir.getByText(/não puderam ser gravadas|não pôde ser gravada/)).toHaveCount(0);

    // 2) e o fim DIZ o que foi preciso fazer para gravar, em português
    await conferir.getByText("1 arquivo precisou de um ajuste para gravar").click();
    await expect(
      conferir.getByText(
        "para conseguir gravar, o programa corrigiu uma medida errada por dentro da " +
          "etiqueta deste MP3 — a música em si não foi alterada, e o programa conferiu " +
          "isso depois de gravar",
      ),
    ).toBeVisible();
    expect(errors).toEqual([]);
  });

  // Fechar com a oferta na tela AVISA, e diz para onde ela foi. Informativo, e
  // não uma confirmação: a lista já não se perde.
  test("fechar com a oferta pendente avisa que ela continua em Organizar", async ({
    page,
  }) => {
    await resetApp(page);
    await addMockFolder(page);
    await comTranscricao(page);
    await dispararCuradoria(page);
    const conferir = page.getByRole("dialog", { name: "Conferir sugestões" });
    // decidida (mantida), nada fica pendente: sair encerra a conferência
    await conferir.getByRole("button", { name: "Manter como está" }).click();
    await expect(conferir.getByText(/Sobrou 1 música sem letra/)).toBeVisible();

    await conferir.getByRole("button", { name: "Voltar para Organizar" }).click();
    await expect(conferir).toHaveCount(0);
    await expect(
      page.getByText(/Ainda há 1 música sem letra\. Escrever a letra ouvindo o áudio continua em "Organizar minhas músicas"/),
    ).toBeVisible();
  });

  // =========================================================================
  // V10.6 — e a porta permanente: a transcrição existe em Configurações
  // =========================================================================
  //
  // A pergunta do fim continua sendo o momento natural. O que muda é que ela
  // deixou de ser a única porta: "quais músicas estão sem letra" é fato da
  // biblioteca, e o backend responde a qualquer momento.
  test("Configurações diz quantas estão sem letra e transcreve sem varredura nenhuma", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);
    await comTranscricao(page);

    await page.getByRole("button", { name: "Organizar minhas músicas" }).click();
    const secao = page.getByTestId("curadoria");
    // o bloco existe SEM ninguém ter varrido nada
    await expect(
      secao.getByText(/músicas da biblioteca estão sem letra/),
    ).toBeVisible();
    await expect(
      secao.getByText(/Escrever a letra ouvindo o áudio leva/),
    ).toBeVisible();

    await secao.getByRole("button", { name: "Começar agora" }).click();

    // e é a MESMA conferência do fim da varredura: a letra de máquina, com o aviso
    const dialog = await irAteASugestao(page, "Letra escrita pela máquina ouvindo o áudio — confira antes de aplicar.");
    await expect(dialog.getByText(/escreveu a letra ouvindo a música/)).toBeVisible();
    expect(errors).toEqual([]);
  });

  // V15.3 — relato de campo: 332 de 5.433 letras escritas, e o computador
  // precisava reiniciar. Tudo morava só na memória. Agora cada letra fica
  // guardada (no banco do app, nunca no MP3) e espera a pessoa conferir.
  test("a letra escrita sobrevive a reabrir o app e espera a pessoa conferir", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);
    await comTranscricao(page);

    await page.getByRole("button", { name: "Organizar minhas músicas" }).click();
    await page.getByTestId("curadoria").getByRole("button", { name: "Começar agora" }).click();
    await irAteASugestao(page, "Letra escrita pela máquina ouvindo o áudio — confira antes de aplicar.");

    // "reiniciar o computador" sem ter conferido nada
    await page.reload();
    await page.getByRole("button", { name: "Organizar minhas músicas" }).click();
    const guardadas = page.getByTestId("letras-guardadas");
    await expect(guardadas.getByText("2 letras já foram escritas e esperam você conferir.")).toBeVisible();
    await guardadas.getByRole("button", { name: "Conferir as letras" }).click();
    const conferir = await irAteASugestao(
      page,
      "Letra escrita pela máquina ouvindo o áudio — confira antes de aplicar.",
    );

    // recusada, ela deixa de esperar — também depois de reabrir
    await conferir.getByRole("button", { name: "Manter como está" }).click();
    await page.reload();
    await page.getByRole("button", { name: "Organizar minhas músicas" }).click();
    await expect(
      page.getByTestId("letras-guardadas").getByText("1 letra já foi escrita e espera você conferir."),
    ).toBeVisible();
    expect(errors).toEqual([]);
  });

  // V16.2 — "Minhas anotações": escreve, acha pela busca, apaga
  test("a anotação é escrita nos detalhes e acha a música pela busca", async ({ page }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);
    await page.getByLabel("Músicas").getByText("Coração Sertanejo").click();
    const painel = page.getByRole("complementary", { name: "Painel de letra" });
    await painel.getByRole("button", { name: "+ Escrever uma anotação" }).click();
    await painel.getByLabel("Minhas anotações").fill("puxar no tom de Ré, depois da chamada");
    await painel.getByRole("button", { name: "Salvar" }).click();
    await expect(painel.getByTestId("anotacoes")).toContainText("puxar no tom de Ré");

    const busca = page.getByPlaceholder("Um pedaço da letra, o nome ou quem canta");
    await busca.fill("chamada");
    await expect(page.getByText(/^1 música\s+encontrada$/)).toBeVisible();

    await busca.fill("");
    await page.getByLabel("Músicas").getByText("Coração Sertanejo").click();
    await painel.getByRole("button", { name: "Editar a anotação" }).click();
    await painel.getByLabel("Minhas anotações").fill("");
    await painel.getByRole("button", { name: "Salvar" }).click();
    await expect(painel.getByRole("button", { name: "+ Escrever uma anotação" })).toBeVisible();
    expect(errors).toEqual([]);
  });

  // V16 — a área de quem organiza: recolhida, com chave, e o publicar
  test("quem organiza guarda a chave e publica as letras para o grupo", async ({ page }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);
    await page.getByRole("button", { name: "Organizar minhas músicas" }).click();
    const area = page.getByTestId("quem-organiza");
    // recolhida: o botão de publicar não fica na frente de quem só recebe
    await expect(area.getByRole("button", { name: "Publicar as letras para o grupo" })).toBeHidden();
    await area.getByText("Para quem organiza as letras do grupo").click();
    await area.getByLabel("Chave do GitHub").fill("chave-de-teste");
    await area.getByRole("button", { name: "Guardar a chave" }).click();
    await area.getByRole("button", { name: "Publicar as letras para o grupo" }).click();
    await expect(area.getByText(/^Publicado: \d+ músicas/)).toBeVisible();
    await area.getByRole("button", { name: "Esquecer a chave" }).click();
    await expect(area.getByLabel("Chave do GitHub")).toBeVisible();
    expect(errors).toEqual([]);
  });

  // =========================================================================
  // V10.9 — e a TERCEIRA porta: a etapa 5 na ficha de UMA música
  // =========================================================================
  //
  // O funil da ficha roda as etapas 1 a 4 e para ali. Com 3% de cobertura
  // medida, "as quatro etapas não acharam nada" é o desfecho TÍPICO daquele
  // clique — e a única coisa que resolveria AQUELA música ficava a duas telas
  // de distância, numa fila que é a pasta inteira.
  //
  // V10.10 — E O BOTÃO DEIXOU DE COBRAR O FUNIL ANTES. Pedido do dono do
  // produto, verbatim: *"No caso específico de mexer música por música quero um
  // botão separado pra fazer transcrição. Pra não precisar rodar todo o fluxo
  // pra depois só poder transcrever."*
  test("a ficha de uma música transcreve direto, sem passar pelo funil", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);
    await comTranscricao(page);

    await page.getByText("sem_tags", { exact: true }).first().click();
    const panel = page.getByLabel("Painel de letra");
    await panel.getByRole("button", { name: "Editar" }).click();

    // o botão está lá antes de qualquer busca, e traz o custo escrito nele
    const transcrever = panel.getByRole("button", {
      name: /^Escrever a letra ouvindo o áudio \(/,
    });
    await expect(transcrever).toBeVisible();
    // e é UM botão para esta ação, nunca dois (a lição da V8)
    await expect(
      panel.getByRole("button", { name: "Começar agora" }),
    ).toHaveCount(0);

    await transcrever.click();

    // é a MESMA conferência das outras duas portas, com a fila de UM item
    const dialog = await irAteASugestao(page, "Letra escrita pela máquina ouvindo o áudio — confira antes de aplicar.");
    await expect(dialog.getByText(/^Falta\s+1\s+para conferir$/)).toBeVisible();
    await dialog.getByRole("button", { name: "Usar o novo", exact: true }).click();
    await dialog.getByRole("button", { name: "Ir ouvir música" }).click();

    /*
      E a ficha, que continuou aberta atrás da revisão, mostra a letra que
      acabou de ir para o arquivo. Sem isto, "Salvar no arquivo" com o campo
      vazio APAGARIA a letra que a transcrição levou minutos para escrever.
    */
    await expect(
      panel.getByRole("textbox", { name: "Letra", exact: true }),
    ).toHaveValue(/na beira do mar sagrado/);
    expect(errors).toEqual([]);
  });

  /*
    V10.11 — O BOTÃO APARECE TAMBÉM PARA A MÚSICA QUE JÁ TEM LETRA.

    A DECISIONS #167 o escondia. O dono reverteu com um caso concreto: um beta
    tester abriu uma música cuja letra terminava em `[MÚSICA]` — letra vinda de
    transcrição, imperfeita — e queria exatamente refazê-la. O caso em que a
    pessoa mais quer transcrever de novo é justamente aquele em que já existe
    letra ruim.

    O que este teste guarda é o caminho inteiro, com a garantia no fim: o botão
    está lá, diz "de novo" e diz que a letra atual vira PROPOSTA de substituição;
    a linha da revisão chega com a marcação de consentimento DESMARCADA; e sem
    marcá-la a gravação é recusada — nada é sobrescrito sem clique (#79).
  */
  test("a ficha de quem JÁ TEM letra também transcreve, e a substituição pede consentimento", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);
    await comTranscricao(page);
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__CANCIONEIRO_MOCK__._ensinarTranscricao(
        "/musicas/mock/com_letra.mp3",
        { letra: "a letra refeita ouvindo o áudio de novo", refrao: null },
      );
    });

    await page.getByText("Coração Sertanejo").first().click();
    const panel = page.getByLabel("Painel de letra");
    await panel.getByRole("button", { name: "Editar" }).click();

    // o rótulo diz "de novo", e a dica diz o que acontece com a letra atual
    const transcrever = panel.getByRole("button", {
      name: /^Escrever a letra de novo, ouvindo o áudio \(/,
    });
    await expect(transcrever).toBeVisible();
    await expect(transcrever).toHaveAttribute(
      "title",
      "Escreve a letra ouvindo o áudio desta música, sem usar a internet." +
        " A letra que está aqui não é apagada: a nova entra como proposta de" +
        " substituição, e você decide antes de gravar.",
    );

    await transcrever.click();

    /*
      A CONFERÊNCIA, com a substituição dita no próprio botão: a sugestão DIZ
      que já há letra, mostra as duas lado a lado, e não existe "Usar o novo"
      genérico — só "Trocar a letra pela nova". É aqui que a promessa se
      cumpre: nada é sobrescrito sem um clique que diga isso (#79, CRÍTICO-1).
    */
    const dialog = await irAteASugestao(page, /refeita ouvindo o áudio de novo/);
    await expect(dialog.getByText(/Já tem letra\. Compare as duas/)).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Usar o novo", exact: true })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Trocar a letra pela nova" }).click();
    await expect(
      page.getByText("1 música teve a letra substituída."),
    ).toBeVisible();

    const noArquivo = await page.evaluate(async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const mock = (window as any).__CANCIONEIRO_MOCK__;
      const songs = await mock.listSongs();
      const alvo = songs.find(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (s: any) => s.title === "Coração Sertanejo",
      );
      return mock.getLyrics(alvo.id);
    });
    expect(noArquivo).toContain("refeita ouvindo o áudio");
    expect(errors).toEqual([]);
  });
});

test.describe("V8 — Marca de instrumental (F17)", () => {
  test("selo 'Instrumental' substitui 'Sem letra' e o editor marca à mão", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);

    // a curadoria marcou uma música sem voz (TXXX:INSTRUMENTAL)
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__CANCIONEIRO_MOCK__._markAsInstrumental(
        "/musicas/mock/sem_letra.mp3",
      );
    });
    await page.reload();

    const lista = page.getByRole("listbox");
    // das duas sem letra, a marcada troca a cobrança pela informação
    await expect(lista.getByText("Instrumental", { exact: true })).toHaveCount(1);
    await expect(lista.getByText("Sem letra", { exact: true })).toHaveCount(1);

    // painel: informação, não pedido de curadoria
    const panel = page.getByLabel("Painel de letra");
    await page.getByText("Instrumental Sem Letra").first().click();
    await expect(panel.getByText("Música instrumental — sem letra.")).toBeVisible();

    // e a marca manual, no editor, muda o selo da lista na hora
    await page.getByText("sem_tags").first().click();
    await panel.getByRole("button", { name: "Editar" }).click();
    await panel
      .getByRole("checkbox", { name: "Esta música é instrumental" })
      .check();
    await panel.getByRole("button", { name: "Salvar no arquivo" }).click();
    await expect(page.getByText("Alterações salvas em sem_tags.mp3.")).toBeVisible();

    await expect(lista.getByText("Instrumental", { exact: true })).toHaveCount(2);
    await expect(lista.getByText("Sem letra", { exact: true })).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  // "Todas as etapas de letra pulam o arquivo — [...] e a varredura em lote
  // do app" (PRD V8/F17). Este é o caminho onde errar custa mais caro: uma
  // peça sem voz com título e artista certos casa com a versão CANTADA no
  // LRCLIB, sai com confiança ALTA — e ALTA chega PRÉ-MARCADA na tela de
  // revisão (DECISIONS #49). Um clique em "Aplicar" e a letra de outra
  // gravação entra no arquivo de quem não pediu nada.
  test("a varredura em lote não propõe letra para música instrumental", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);

    // sem a marca, esta música é a candidata MÉDIA "com letra encontrada"
    // (é assim que o teste da F13 a usa) — o contraste é o ponto do teste
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__CANCIONEIRO_MOCK__._markAsInstrumental(
        "/musicas/mock/sem_letra.mp3",
      );
    });
    await page.reload();

    await dispararCuradoria(page);

    // sobra só a sem_tags, que só preenchia e foi gravada sozinha: a
    // instrumental é OLHADA (V10 — o caminho único não filtra na porta), mas
    // nenhuma etapa de letra roda para ela, e não sobra decisão nenhuma
    await expect(page.getByText(/1 música teve título ou artista corrigido/)).toBeVisible();
    const dialog = page.getByRole("dialog", { name: "Conferir sugestões" });
    await expect(dialog.getByRole("heading", { name: "Pronto! Você conferiu todas." })).toBeVisible();
    await expect(dialog.getByText("Instrumental Sem Letra")).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

test.describe("V8 — instrumental sem etiqueta (QA ALTO-5)", () => {
  // O único caso em que as três implementações discordavam: uma pasta de
  // instrumentais marcados pela CLI, sem etiqueta de artista. O Rust os
  // entrega ("instrumental sem letra ainda pode — e deve — ter título e
  // artista corretos", PRD V8/F17); o app os excluía da contagem, dava zero e
  // desabilitava o botão dizendo que a pasta estava completa.
  test("instrumental sem artista entra na varredura — e não recebe proposta de letra", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__CANCIONEIRO_MOCK__._markAsInstrumental(
        "/musicas/mock/sem_tags.mp3",
      );
    });
    await page.reload();

    // a contagem (que vem do backend) olha as TRÊS, e o disparo continua vivo
    await page.getByRole("button", { name: "Organizar minhas músicas" }).click();
    await expect(page.getByText(/3 músicas nesta pasta/)).toBeVisible();
    const disparo = page.getByRole("button", { name: "Completar agora" });
    await expect(disparo).toBeEnabled();
    await disparo.click();

    // ela entra: o que ela pode ganhar é NOME, que só preenchia — gravado
    // sozinho. E nenhuma etapa de letra rodou para ela: a única sugestão que
    // sobra é a letra da OUTRA música
    await expect(page.getByText(/1 música teve título ou artista corrigido/)).toBeVisible();
    const dialog = page.getByRole("dialog", { name: "Conferir sugestões" });
    await expect(dialog.getByText(/^Falta\s+1\s+para conferir$/)).toBeVisible();
    await expect(dialog.getByRole("heading", { level: 2 })).toContainText("Instrumental Sem Letra");
    expect(errors).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// V15 — telas pequenas e letra grande
// ---------------------------------------------------------------------------
//
// Um notebook 1366×768 com o Windows em 150% deixa ~910×450 de tela útil. É o
// pior caso real do público (pessoas mais velhas, que aumentam tudo), e só um
// navegador de verdade mede se a busca, a lista e o player cabem.
test.describe("V15 — tela pequena e tamanho da letra", () => {
  test.use({ viewport: { width: 910, height: 450 } });

  test("a 910×450 a lateral vira gaveta, e busca, lista e player continuam à vista", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await resetApp(page);
    await addMockFolder(page);

    // a lateral sumiu para dar espaço; a busca e o player estão na tela
    await expect(page.getByRole("navigation", { name: "Listas e pastas" })).toBeHidden();
    const busca = page.getByPlaceholder("Um pedaço da letra, o nome ou quem canta");
    await expect(busca).toBeInViewport();
    await expect(page.getByRole("button", { name: "Tocar", exact: true })).toBeInViewport();
    await busca.fill(LETRA_TRECHO);
    await expect(page.getByRole("option").first()).toBeInViewport();

    // a gaveta abre pelo nome, mostra as listas, e fecha pelo nome
    await page.getByRole("button", { name: "Listas e pastas" }).click();
    const gaveta = page.getByRole("navigation", { name: "Listas e pastas" });
    await expect(gaveta).toBeVisible();
    await expect(gaveta.getByRole("button", { name: "Nova lista" })).toBeVisible();
    await gaveta.getByRole("button", { name: "Fechar" }).click();
    await expect(gaveta).toBeHidden();

    // nada passa da largura da janela: rolar de lado é perder metade da tela
    const larguraDoConteudo = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(larguraDoConteudo).toBeLessThanOrEqual(910);
    expect(errors).toEqual([]);
  });

  test("o tamanho da letra fica guardado e volta ao reabrir", async ({ page }) => {
    await resetApp(page);
    const grande = page.getByRole("button", { name: "Letra muito grande" });
    await grande.click();
    await expect(grande).toHaveAttribute("aria-pressed", "true");
    await page.reload();
    await expect(page.getByRole("button", { name: "Letra muito grande" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });
});

test.describe("Escala: 2.000 músicas", () => {
  test("lista virtualizada rola e busca responde rápido", async ({ page }) => {
    await resetApp(page);
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__CANCIONEIRO_MOCK__._seedSongs(2000);
    });
    await page.reload();

    const list = page.getByRole("listbox", { name: "Músicas" });
    await expect(list).toBeVisible();
    // a segunda linha com o nome do arquivo (V6) também vale em escala
    await expect(page.getByTestId("song-filename").first()).toHaveText(
      /^musica_\d+\.mp3$/,
    );
    // rola até o fim sem travar (virtualização: DOM pequeno)
    await list.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    const renderedRows = await page.getByRole("option").count();
    expect(renderedRows).toBeLessThan(120);

    const search = page.getByPlaceholder("Um pedaço da letra, o nome ou quem canta");
    const t0 = Date.now();
    await search.fill("Música 1999");
    await expect(page.getByText(/^1 música\s+encontrada$/)).toBeVisible();
    // limite folgado para E2E (inclui debounce 150ms + render)
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});
