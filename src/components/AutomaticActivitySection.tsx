"use client";

import { useCallback, useEffect, useState } from "react";
import { BarChart3, BookOpenCheck, ChevronDown, ChevronLeft, ChevronRight, Gift, Loader2, Search, Target } from "lucide-react";
import type { ReportSummary, StudentCategoryMetric } from "@/lib/weekly-management-report-types";

const number = new Intl.NumberFormat("pt-BR");
const decimal = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const percent = (value: number | null | undefined) => typeof value === "number" ? `${decimal.format(value)}%` : "—";
type Option = { id: string; name: string };
type Student = { studentId: string; studentName: string; approvedQuantity: number; proportionalPoints: number; specialBonusPoints: number; pendingActivities: number };
type ListResponse = { students: Student[]; pagination: { page: number; total: number; totalPages: number }; filters: { classes: Option[]; educators: Option[]; categories: Option[] } };

function Metric({ label, value, icon, detail }: { label: string; value: number; icon: React.ReactNode; detail?: string }) {
  return <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5"><div className="flex items-center gap-2 text-slate-500"><span className="text-orange-500">{icon}</span><p className="text-xs font-black uppercase tracking-wide">{label}</p></div><p className="mt-3 text-2xl font-black text-slate-900 sm:text-3xl">{number.format(value)}</p>{detail && <p className="mt-1 text-xs text-slate-500">{detail}</p>}</div>;
}

export default function AutomaticActivitySection({ reportId, schoolId, summary }: { reportId: string; schoolId?: string; summary: ReportSummary }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [data, setData] = useState<ListResponse | null>(null);
  const [search, setSearch] = useState("");
  const [classId, setClassId] = useState("");
  const [educatorId, setEducatorId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [status, setStatus] = useState("ALL");
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState("");
  const [details, setDetails] = useState<Record<string, StudentCategoryMetric[]>>({});
  const [detailLoading, setDetailLoading] = useState("");

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true); setError("");
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: "20", search, classId, educatorId, categoryId, status });
      if (schoolId) params.set("schoolId", schoolId);
      const response = await fetch(`/api/management-reports/${encodeURIComponent(reportId)}/activities?${params}`, { credentials: "include", cache: "no-store", signal });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Não foi possível carregar as atividades.");
      setData(body);
    } catch (reason) {
      if (reason instanceof DOMException && reason.name === "AbortError") return;
      setError(reason instanceof Error ? reason.message : "Não foi possível carregar as atividades.");
    } finally { setLoading(false); }
  }, [categoryId, classId, educatorId, page, reportId, schoolId, search, status]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => void load(controller.signal), 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [load, open]);

  async function toggleStudent(studentId: string) {
    if (expanded === studentId) { setExpanded(""); return; }
    setExpanded(studentId);
    if (details[studentId]) return;
    setDetailLoading(studentId);
    try {
      const params = new URLSearchParams({ studentId }); if (schoolId) params.set("schoolId", schoolId);
      const response = await fetch(`/api/management-reports/${encodeURIComponent(reportId)}/activities?${params}`, { credentials: "include", cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setDetails((current) => ({ ...current, [studentId]: body.categories || [] }));
    } catch { setError("Não foi possível carregar o detalhamento do aluno."); }
    finally { setDetailLoading(""); }
  }

  const updateFilter = (setter: (value: string) => void, value: string) => { setter(value); setPage(1); setExpanded(""); };
  return <section className="rounded-3xl border border-slate-200 bg-white shadow-sm">
    <div className="p-5 sm:p-7"><div className="flex items-start justify-between gap-4"><div><h2 className="text-xl font-black text-slate-900 sm:text-2xl">Atividades pedagógicas</h2><p className="mt-1 text-sm leading-6 text-slate-500">O cumprimento usa quantidades aprovadas e metas congeladas; pontos proporcionais e bônus especiais permanecem separados.</p></div><button type="button" aria-label={open ? "Recolher atividades pedagógicas" : "Expandir atividades pedagógicas"} aria-expanded={open} onClick={() => setOpen((value) => !value)} className="rounded-xl border border-slate-200 p-2 text-slate-600 hover:bg-slate-50">{open ? <ChevronDown/> : <ChevronRight/>}</button></div>
      <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Metric icon={<BookOpenCheck size={19}/>} label="Quantidade aprovada" value={summary.approvedQuantity || 0}/><Metric icon={<BarChart3 size={19}/>} label="Pontos proporcionais" value={summary.pointsAwarded}/><Metric icon={<Gift size={19}/>} label="Bônus especiais" value={summary.specialBonusPoints || 0}/><Metric icon={<Target size={19}/>} label="Pendentes" value={summary.pendingActivities || 0} detail={`${number.format(summary.correctedActivities || 0)} corrigidas · ${number.format(summary.rejectedActivities || 0)} rejeitadas`}/>
      </div>
    </div>
    {open && <div className="border-t border-slate-200 p-4 sm:p-7">
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5"><label className="relative md:col-span-2 xl:col-span-1"><Search className="absolute left-3 top-3 text-slate-400" size={18}/><input aria-label="Pesquisar aluno" value={search} onChange={(event) => updateFilter(setSearch, event.target.value)} placeholder="Pesquisar aluno" className="w-full rounded-xl border py-2.5 pl-10 pr-3"/></label>
        <select aria-label="Filtrar turma" value={classId} onChange={(event) => updateFilter(setClassId, event.target.value)} className="rounded-xl border p-2.5"><option value="">Todas as turmas</option>{data?.filters.classes.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
        <select aria-label="Filtrar educador" value={educatorId} onChange={(event) => updateFilter(setEducatorId, event.target.value)} className="rounded-xl border p-2.5"><option value="">Todos os educadores</option>{data?.filters.educators.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
        <select aria-label="Filtrar categoria" value={categoryId} onChange={(event) => updateFilter(setCategoryId, event.target.value)} className="rounded-xl border p-2.5"><option value="">Todas as categorias</option>{data?.filters.categories.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
        <select aria-label="Filtrar situação" value={status} onChange={(event) => updateFilter(setStatus, event.target.value)} className="rounded-xl border p-2.5"><option value="ALL">Todas as situações</option><option value="APPROVED">Aprovadas</option><option value="PENDING">Pendentes</option><option value="CORRECTED">Corrigidas</option><option value="REJECTED">Rejeitadas</option></select>
      </div>
      {error && <p role="alert" className="mt-4 rounded-xl bg-rose-50 p-3 text-sm font-semibold text-rose-700">{error}</p>}
      {loading && !data ? <Loader2 className="mx-auto my-10 animate-spin text-orange-500"/> : <div className="mt-4 space-y-2">{data?.students.map((student) => <article key={student.studentId} className="overflow-hidden rounded-2xl border border-slate-200"><button type="button" aria-expanded={expanded === student.studentId} onClick={() => void toggleStudent(student.studentId)} className="flex w-full flex-col gap-3 p-4 text-left sm:flex-row sm:items-center sm:justify-between"><span className="flex min-w-0 items-center gap-2">{expanded === student.studentId ? <ChevronDown size={18}/> : <ChevronRight size={18}/>}<b className="truncate">{student.studentName}</b></span><span className="grid w-full grid-cols-2 gap-x-4 gap-y-1 text-xs text-slate-600 sm:w-auto sm:grid-cols-4"><span>Aprovado <b className="block text-sm text-slate-900">{number.format(student.approvedQuantity)}</b></span><span>Pontos <b className="block text-sm text-slate-900">{number.format(student.proportionalPoints)}</b></span><span>Bônus <b className="block text-sm text-slate-900">{number.format(student.specialBonusPoints)}</b></span><span>Pendências <b className="block text-sm text-slate-900">{number.format(student.pendingActivities)}</b></span></span></button>
          {expanded === student.studentId && <div className="border-t bg-slate-50 p-3 sm:p-4">{detailLoading === student.studentId ? <Loader2 className="mx-auto my-5 animate-spin"/> : <div className="grid gap-3 lg:grid-cols-2">{details[student.studentId]?.map((metric) => <div key={metric.categoryId} className="rounded-xl border bg-white p-4"><h4 className="font-black text-slate-900">{metric.categoryName}</h4><dl className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4"><div><dt className="text-slate-500">Meta</dt><dd className="font-bold">{number.format(metric.goal)}</dd></div><div><dt className="text-slate-500">Aprovado</dt><dd className="font-bold">{number.format(metric.realized)}</dd></div><div><dt className="text-slate-500">Cumprimento</dt><dd className="font-bold">{percent(metric.performancePercentage)}</dd></div><div><dt className="text-slate-500">Pontos</dt><dd className="font-bold">{number.format(metric.creditedPoints || 0)}</dd></div><div><dt className="text-slate-500">Pendentes</dt><dd className="font-bold">{number.format(metric.pendingActivities || 0)}</dd></div><div><dt className="text-slate-500">Corrigidas</dt><dd className="font-bold">{number.format(metric.correctedActivities || 0)}</dd></div><div><dt className="text-slate-500">Rejeitadas</dt><dd className="font-bold">{number.format(metric.rejectedActivities || 0)}</dd></div></dl></div>)}</div>}</div>}
        </article>)}{data && !data.students.length && <p className="p-8 text-center text-sm text-slate-500">Nenhum aluno encontrado para os filtros selecionados.</p>}</div>}
      {data && <div className="mt-4 flex flex-col items-center justify-between gap-3 text-sm sm:flex-row"><span>{number.format(data.pagination.total)} aluno(s) · página {data.pagination.page} de {data.pagination.totalPages}</span><div className="flex gap-2"><button type="button" disabled={page <= 1 || loading} onClick={() => setPage((value) => value - 1)} className="rounded-xl border p-2 disabled:opacity-40" aria-label="Página anterior"><ChevronLeft/></button><button type="button" disabled={page >= data.pagination.totalPages || loading} onClick={() => setPage((value) => value + 1)} className="rounded-xl border p-2 disabled:opacity-40" aria-label="Próxima página"><ChevronRight/></button></div></div>}
    </div>}
  </section>;
}
