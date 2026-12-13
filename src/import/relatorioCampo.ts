import type { Db, Publicador, RelatorioMes } from '../domain/types';
import { auxiliarNoMes, novoPublicador } from '../domain/types';
import { chaveMes } from '../domain/serviceYear';

/**
 * Importador do relatório de campo mensal.
 *
 * Planilha (.xlsx/.csv ou colada do Google Planilhas), primeira linha = cabeçalho:
 *   Nome | Participou | Estudos | Horas | Observações | Enviado em
 * O mês de destino é escolhido na tela de importação, entre os meses já criados em Relatórios.
 * "Enviado em" não define o mês (há quem relate no fim do próprio mês); é guardado em cada relatório.
 *
 * JSON também é aceito:
 *   [ {nome, mes, participou, estudos, auxiliar, horas, observacoes}, ... ]
 *   { mes: "2026-09", relatorios: [ {nome, participou, ...}, ... ] }
 * Os nomes de campo são procurados por apelidos (ver ALIASES).
 */
export interface LinhaImportada {
  mes: string; // AAAA-MM
  id?: string;
  nome: string;
  relatorio: RelatorioMes;
}

/** Linha lida do arquivo, antes de definir o mês (planilhas não trazem o mês). */
export interface LinhaLida extends Omit<LinhaImportada, 'mes'> {
  /** Mês escrito no próprio arquivo, se houver. Serve só para conferência: vale o escolhido na tela. */
  mes: string | null;
}

const ALIASES = {
  id: ['id', 'publicadorId', 'publisherId', 'codigo'],
  nome: ['nome', 'name', 'publicador', 'publisher', 'nomeCompleto'],
  mes: ['mes', 'mês', 'month', 'periodo', 'competencia'],
  ano: ['ano', 'year'],
  participou: ['participou', 'participouNoMinisterio', 'participou_no_ministerio', 'shared', 'pregou'],
  estudos: ['estudos', 'estudosBiblicos', 'estudos_biblicos', 'bibleStudies', 'studies'],
  auxiliar: ['auxiliar', 'pioneiroAuxiliar', 'pioneiro_auxiliar', 'auxiliaryPioneer'],
  horas: ['horas', 'hours'],
  creditos: ['creditos', 'créditos', 'credito', 'crédito', 'creditosHoras', 'credits'],
  obs: ['obs', 'observacoes', 'observações', 'observacao', 'observação', 'comentarios', 'remarks', 'notes'],
  enviado: ['enviado em', 'enviadoEm', 'enviado', 'data de envio', 'carimbo de data/hora', 'timestamp'],
};

function pegar(o: Record<string, unknown>, chaves: string[]): unknown {
  for (const k of chaves) if (k in o) return o[k];
  const lower = Object.fromEntries(Object.entries(o).map(([k, v]) => [k.toLowerCase(), v]));
  for (const k of chaves) if (k.toLowerCase() in lower) return lower[k.toLowerCase()];
  return undefined;
}

function bool(v: unknown): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v > 0;
  if (typeof v === 'string') return ['sim', 's', 'yes', 'y', 'true', '1', 'x'].includes(v.trim().toLowerCase());
  return false;
}

function numero(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

export function normalizarMes(v: unknown, ano?: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  let m: RegExpMatchArray | null;
  if ((m = s.match(/^(\d{4})-(\d{1,2})/))) return chaveMes(+m[1], +m[2]);
  if ((m = s.match(/^(\d{1,2})[/-](\d{4})$/))) return chaveMes(+m[2], +m[1]);
  if ((m = s.match(/^\d{1,2}[/-](\d{1,2})[/-](\d{4})$/))) return chaveMes(+m[2], +m[1]);
  if (/^\d{1,2}$/.test(s) && ano) return chaveMes(Number(ano), Number(s));
  return null;
}

export function normalizarNome(nome: string): string {
  return nome
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * "30/11/2026, 20:00", "2026-11-30 20:00" ou uma data do Excel → "2026-11-30T20:00" (sem hora: "2026-11-30").
 * Mantém o horário escrito na planilha, sem converter fuso. null se não for uma data válida.
 */
export function lerEnvio(v: unknown): string | null {
  let a: number, m: number, d: number;
  let h: number | null = null;
  let min = 0;
  if (v instanceof Date) {
    if (isNaN(+v)) return null;
    [a, m, d, h, min] = [v.getFullYear(), v.getMonth() + 1, v.getDate(), v.getHours(), v.getMinutes()];
  } else if (typeof v === 'string') {
    const r = v.trim().match(/^(?:(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})|(\d{4})-(\d{1,2})-(\d{1,2}))(?!\d)(?:[,\sT]+(\d{1,2}):(\d{2}))?/);
    if (!r) return null;
    if (r[1]) [d, m, a] = [+r[1], +r[2], +r[3] + (r[3].length === 2 ? 2000 : 0)];
    else [a, m, d] = [+r[4], +r[5], +r[6]];
    if (r[7]) [h, min] = [+r[7], +r[8]];
  } else return null;
  const data = new Date(a, m - 1, d);
  if (data.getMonth() !== m - 1 || data.getDate() !== d || (h ?? 0) > 23 || min > 59) return null;
  const dois = (n: number) => String(n).padStart(2, '0');
  return `${a}-${dois(m)}-${dois(d)}${h === null ? '' : `T${dois(h)}:${dois(min)}`}`;
}

function deObjetos(lista: unknown[], mesGeral: string | null, ignorarSemNome: boolean): LinhaLida[] {
  const out: LinhaLida[] = [];
  lista.forEach((item, i) => {
    if (!item || typeof item !== 'object') throw new Error(`Registro ${i + 1} inválido.`);
    const o = item as Record<string, unknown>;
    const mes = normalizarMes(pegar(o, ALIASES.mes), pegar(o, ALIASES.ano)) ?? mesGeral;
    const nome = String(pegar(o, ALIASES.nome) ?? '').trim().replace(/\s+/g, ' ');
    if (!nome) {
      if (ignorarSemNome) return;
      throw new Error(`Registro ${i + 1}: nome do publicador não informado.`);
    }
    const horas = numero(pegar(o, ALIASES.horas));
    const estudos = numero(pegar(o, ALIASES.estudos));
    const creditos = numero(pegar(o, ALIASES.creditos));
    const p = pegar(o, ALIASES.participou);
    const enviadoEm = lerEnvio(pegar(o, ALIASES.enviado));
    const id = pegar(o, ALIASES.id);
    out.push({
      mes,
      id: id === undefined || id === '' ? undefined : String(id),
      nome,
      relatorio: {
        // Se o campo não vier, considera que participou quem relatou horas ou estudos.
        participou: p === undefined || p === '' ? (horas ?? 0) > 0 || (estudos ?? 0) > 0 : bool(p),
        estudos,
        auxiliar: bool(pegar(o, ALIASES.auxiliar)),
        horas,
        ...(creditos !== null && { creditos }),
        obs: String(pegar(o, ALIASES.obs) ?? '').trim(),
        ...(enviadoEm && { enviadoEm }),
      },
    });
  });
  return out;
}

/** Lê o JSON sem exigir o mês (a prévia pede o mês quando faltar). */
export function lerJsonRelatorio(texto: string): LinhaLida[] {
  let dados: unknown;
  try {
    dados = JSON.parse(texto);
  } catch {
    throw new Error('O arquivo não é um JSON válido.');
  }
  let mesGeral: string | null = null;
  let lista: unknown[];
  if (Array.isArray(dados)) lista = dados;
  else if (dados && typeof dados === 'object') {
    const o = dados as Record<string, unknown>;
    mesGeral = normalizarMes(pegar(o, ALIASES.mes), pegar(o, ALIASES.ano));
    const arr = Object.values(o).find(Array.isArray);
    if (!arr) throw new Error('Não encontrei a lista de relatórios dentro do JSON.');
    lista = arr;
  } else throw new Error('Formato de JSON não reconhecido.');

  return deObjetos(lista, mesGeral, false);
}

export function analisarJson(texto: string): LinhaImportada[] {
  return lerJsonRelatorio(texto).map((l, i) => {
    if (!l.mes) throw new Error(`Registro ${i + 1} (${l.nome}): mês não informado.`);
    return { id: l.id, nome: l.nome, relatorio: l.relatorio, mes: l.mes };
  });
}

/** Planilha .xlsx/.xls/.ods/.csv com cabeçalho na primeira linha. */
export async function lerPlanilhaRelatorio(arquivo: ArrayBuffer): Promise<LinhaLida[]> {
  const XLSX = await import('xlsx');
  const b = new Uint8Array(arquivo);
  const binario = (b[0] === 0x50 && b[1] === 0x4b) || (b[0] === 0xd0 && b[1] === 0xcf);
  if (!binario) {
    let texto: string;
    try {
      texto = new TextDecoder('utf-8', { fatal: true }).decode(b);
    } catch {
      texto = new TextDecoder('windows-1252').decode(b);
    }
    return lerColadoRelatorio(texto.replace(/^\uFEFF/, ''));
  }
  const wb = XLSX.read(b, { cellDates: true });
  const aba = wb.Sheets[wb.SheetNames[0]];
  return deObjetos(XLSX.utils.sheet_to_json<Record<string, unknown>>(aba, { defval: '', raw: true }), null, true);
}

/** Texto copiado de uma planilha (tabulação) ou CSV (; ou ,), com o cabeçalho na primeira linha. */
export function lerColadoRelatorio(texto: string): LinhaLida[] {
  const linhas = texto.replace(/\r/g, '').split('\n').filter((l) => l.trim());
  if (linhas.length < 2) return [];
  const sep = linhas[0].includes('\t') ? '\t' : linhas[0].includes(';') ? ';' : ',';
  const celulas = (l: string) => (sep === ',' ? l.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/) : l.split(sep)).map((c) => c.trim().replace(/^"(.*)"$/, '$1'));
  const cab = celulas(linhas[0]);
  const objs = linhas.slice(1).map((l) => {
    const cel = celulas(l);
    return Object.fromEntries(cab.map((c, i) => [c, cel[i] ?? '']));
  });
  return deObjetos(objs, null, true);
}

/** Meses diferentes escritos no próprio arquivo (vazio quando o arquivo não informa mês). */
export function mesesDoArquivo(linhas: LinhaLida[]): string[] {
  return [...new Set(linhas.flatMap((l) => (l.mes ? [l.mes] : [])))].sort();
}

/** Põe todas as linhas no mês escolhido na importação. */
export function comMes(linhas: LinhaLida[], mes: string): LinhaImportada[] {
  return linhas.map((l) => ({ id: l.id, nome: l.nome, relatorio: l.relatorio, mes }));
}

/** Pioneiro regular/especial, missionário ou auxiliar permanente: relatam horas normalmente. */
export function relataHoras(p: Publicador): boolean {
  return p.auxiliarPermanente || p.privilegios.some((x) => x === 'pioneiro_regular' || x === 'pioneiro_especial' || x === 'missionario');
}

/** Inativo que participou no mês mais recente do seu histórico volta a ser ativo. */
function reativaria(p: Publicador, linha: LinhaImportada): boolean {
  if (!p.inativo || !linha.relatorio.participou) return false;
  return Object.keys(p.relatorios).every((m) => m <= linha.mes);
}

/**
 * A importação desta linha não muda nada: o publicador já tem o mesmo relatório no mês,
 * a mesma designação de PA e não seria reativado.
 */
export function semAlteracao(p: Publicador | null | undefined, linha: LinhaImportada): boolean {
  const atual = p?.relatorios[linha.mes];
  if (!p || !atual || reativaria(p, linha)) return false;
  const novo = linha.relatorio;
  return (
    atual.participou === novo.participou &&
    (atual.estudos ?? null) === (novo.estudos ?? null) &&
    (atual.horas ?? null) === (novo.horas ?? null) &&
    !!atual.auxiliar === !!novo.auxiliar &&
    (atual.obs ?? '').trim() === (novo.obs ?? '').trim() &&
    (novo.creditos == null || novo.creditos === atual.creditos) &&
    // Data de envio nova conta como alteração: reimportar a planilha preenche relatórios gravados sem ela.
    (!novo.enviadoEm || novo.enviadoEm === atual.enviadoEm) &&
    (p.auxiliarPermanente || p.auxiliarMeses.includes(linha.mes) === !!novo.auxiliar)
  );
}

export interface ItemPrevia {
  linha: LinhaImportada;
  publicador: Publicador | null;
  /** Já existia relatório deste mês para o publicador. */
  sobrescreve: boolean;
  /** Publicador marcado como inativo que voltou a participar — será reativado. */
  reativa: boolean;
}

export interface Previa {
  meses: string[];
  itens: ItemPrevia[];
  /** Publicadores (não arquivados) sem relatório nos meses importados. */
  semRelatorio: Publicador[];
}

export function prever(db: Db, linhas: LinhaImportada[]): Previa {
  const porNome = new Map(db.publicadores.map((p) => [normalizarNome(p.nome), p]));
  const porId = new Map(db.publicadores.map((p) => [p.id, p]));
  const itens = linhas.map((l) => {
    const publicador = (l.id && porId.get(l.id)) || porNome.get(normalizarNome(l.nome)) || null;
    // Quem foi designado pioneiro auxiliar (no mês ou permanente) conta como auxiliar mesmo que o arquivo não diga.
    const auxiliar = l.relatorio.auxiliar || (!!publicador && auxiliarNoMes(publicador, l.mes));
    const linha = { ...l, relatorio: { ...l.relatorio, auxiliar } };
    return {
      linha,
      publicador,
      sobrescreve: !!publicador?.relatorios[linha.mes],
      reativa: !!publicador && reativaria(publicador, linha),
    };
  });
  const meses = [...new Set(linhas.map((l) => l.mes))].sort();
  const relataram = new Set(itens.filter((i) => i.publicador).map((i) => `${i.publicador!.id}|${i.linha.mes}`));
  const semRelatorio = db.publicadores.filter(
    (p) => !p.arquivado && meses.some((m) => !relataram.has(`${p.id}|${m}`)),
  );
  return { meses, itens, semRelatorio };
}

/** Grava os relatórios no banco. Linhas iguais ao que já existe são puladas. Retorna quantos registros foram alterados. */
export function aplicar(db: Db, previa: Previa, arquivo: string, criarNaoEncontrados: boolean): number {
  let n = 0;
  const data = new Date().toISOString();
  for (const item of previa.itens) {
    let p = item.publicador ? db.publicadores.find((x) => x.id === item.publicador!.id) : undefined;
    if (!p && criarNaoEncontrados) {
      p = novoPublicador({ nome: item.linha.nome });
      db.publicadores.push(p);
    }
    if (!p || semAlteracao(p, item.linha)) continue;
    if (reativaria(p, item.linha)) {
      p.inativo = false;
      delete p.inativoEm;
    }
    // Créditos costumam ser digitados no cartão: sem a coluna na importação, mantém os que já existiam.
    const creditos = p.relatorios[item.linha.mes]?.creditos;
    p.relatorios[item.linha.mes] = { ...(creditos != null && { creditos }), ...item.linha.relatorio, importadoEm: data };
    // Marcar/desmarcar PA na prévia também vale como designação do mês.
    if (!p.auxiliarPermanente) {
      const mes = item.linha.mes;
      const tem = p.auxiliarMeses.includes(mes);
      if (item.linha.relatorio.auxiliar && !tem) p.auxiliarMeses = [...p.auxiliarMeses, mes].sort();
      if (!item.linha.relatorio.auxiliar && tem) p.auxiliarMeses = p.auxiliarMeses.filter((m) => m !== mes);
    }
    n++;
  }
  if (n === 0) return 0;
  for (const mes of previa.meses) {
    // Reimportar o mesmo mês acrescenta ao histórico; só o registro "mês criado à mão/no cartão" é substituído.
    db.importacoes = db.importacoes.filter((i) => i.mes !== mes || (i.arquivo && i.arquivo !== '(manual)'));
    db.importacoes.push({ mes, arquivo, data, registros: previa.itens.filter((i) => i.linha.mes === mes).length });
  }
  db.importacoes.sort((a, b) => a.mes.localeCompare(b.mes) || a.data.localeCompare(b.data));
  return n;
}
