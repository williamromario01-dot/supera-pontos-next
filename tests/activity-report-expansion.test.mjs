import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(path, "utf8");

test("atividades pedagógicas mantêm resumo visível e detalhamento fechado por padrão", async () => {
  const source = await read("src/components/AutomaticActivitySection.tsx");
  assert.match(source, /useState\(false\)/);
  assert.match(source, /Quantidade aprovada/);
  assert.match(source, /Pontos proporcionais/);
  assert.match(source, /Bônus especiais/);
  assert.match(source, /aria-expanded=\{open\}/);
  assert.match(source, /open &&/);
});

test("primeiro nível possui pesquisa, filtros e paginação backend", async () => {
  const [component, route] = await Promise.all([
    read("src/components/AutomaticActivitySection.tsx"),
    read("src/app/api/management-reports/[id]/activities/route.ts"),
  ]);
  for (const label of ["Pesquisar aluno", "Filtrar turma", "Filtrar educador", "Filtrar categoria", "Filtrar situação"]) assert.match(component, new RegExp(label));
  assert.match(route, /localeCompare\(b\.studentName, "pt-BR"\)/);
  assert.match(route, /pageSize/);
  assert.match(route, /slice\(\(page - 1\) \* pageSize, page \* pageSize\)/);
});

test("segundo nível carrega categorias por aluno somente sob demanda", async () => {
  const component = await read("src/components/AutomaticActivitySection.tsx");
  assert.match(component, /studentId/);
  assert.match(component, /toggleStudent/);
  assert.match(component, /details\[studentId\]/);
  for (const label of ["Meta", "Aprovado", "Cumprimento", "Pontos", "Pendentes", "Corrigidas", "Rejeitadas"]) assert.match(component, new RegExp(label));
});

test("payload principal omite apenas detalhes automáticos e Excel continua no snapshot completo", async () => {
  const [reportRoute, excelRoute] = await Promise.all([
    read("src/app/api/management-reports/[id]/route.ts"),
    read("src/app/api/management-reports/[id]/excel/route.ts"),
  ]);
  assert.match(reportRoute, /scoringMode === "automatic"/);
  assert.match(reportRoute, /categoryMetrics: \[\]/);
  assert.match(excelRoute, /weeklyReports/);
  assert.doesNotMatch(excelRoute, /categoryMetrics: \[\]/);
});

