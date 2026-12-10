import {useCallback, useEffect, useRef, useState} from 'react';
import {Bot, BrainCircuit, CalendarClock, Check, ChevronDown, CircleCheck, Clapperboard, Ellipsis, Loader2, MessageSquare, Newspaper, Pencil, Pin, PinOff, Play, Plus, RefreshCw, RotateCcw, Search, Sparkles, Square, Trash2, Users, X, type LucideIcon} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Dialog, DialogContent, DialogDescription, DialogTitle} from '@/components/ui/dialog';
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger} from '@/components/ui/dropdown-menu';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {Switch} from '@/components/ui/switch';
import {Tabs, TabsList, TabsTrigger} from '@/components/ui/tabs';
import {Textarea} from '@/components/ui/textarea';
import {cn} from '@/lib/utils';
import ListSkeleton from '@/components/common/ListSkeleton';
import EmptyState from '@/components/common/EmptyState';
import {localZone, nextRun, nextRuns} from '../shared/cron';
import {ALL_EXTERNAL, MAX_ACCOUNT_REELS} from '../shared/types';
import {accountApi, automationsApi, chatApi, fmtAgo, inspirationApi, sourcesApi, syncApi, useSocket, type Automation, type AutomationInput, type AutomationRun, type MemoryEntry, type MemoryInput, type MemoryKind, type AutomationRunStep, type AutomationStep, type AutomationsView, type AutomationAgent, type InspirationAccount, type OwnReel, type OwnReelList, type SourcesView} from './api';
import {useConfirm} from './confirm';
import {AgentLogo} from './AgentLogo';
import {EFFORT_LABELS} from './ChatControls';
import {Avatar} from './Inspiration';
import {useStudio} from './studio';

// Automatizaciones: the open project's flows on a cron, and what they did. The server runs them (server/automations.ts).
// A flow reads as a timeline: its schedule, then each step with its kind. An agent's step is a conversation in the
// project's history, which opens in the side panel.

const PRESETS = [
  {label: 'Cada hora', cron: '0 * * * *'},
  {label: 'Cada 4 horas', cron: '0 */4 * * *'},
  {label: 'Cada día a las 9', cron: '0 9 * * *'},
  {label: 'Lunes a viernes a las 9', cron: '0 9 * * 1-5'},
  {label: 'Los lunes a las 9', cron: '0 9 * * 1'},
];
const DEFAULT_REELS = 10;
// The kinds of step, in the order the menu offers them.
const STEP_KINDS: Record<AutomationStep['type'], {label: string; icon: LucideIcon; description: string; blank: AutomationStep}> = {
  agent: {label: 'Agente', icon: Bot, description: 'Un agente autónomo hace lo que le pidas, sin preguntarte nada.', blank: {type: 'agent', prompt: ''}},
  sources: {label: 'Extraer fuentes', icon: Newspaper, description: 'Un agente recorre tus Fuentes de información y guarda lo nuevo. Sin tu Chrome.', blank: {type: 'sources', sources: []}},
  account: {label: 'Actualizar Mi cuenta', icon: RefreshCw, description: 'Descarga tus reels más recientes con sus números y tu perfil.', blank: {type: 'account', limit: DEFAULT_REELS}},
  post: {label: 'Actualizar un post', icon: Clapperboard, description: 'Trae los números y la metadata de un reel de Mi cuenta.', blank: {type: 'post', code: '', label: ''}},
  external: {label: 'Actualizar cuenta externa', icon: Sparkles, description: 'Trae los reels más recientes de una cuenta de Inspiración, o de todas, con sus números, y su perfil. No analiza nada.', blank: {type: 'external', username: '', limit: DEFAULT_REELS}},
};
const stepText = (s: AutomationStep) =>
  s.type === 'agent' ? s.prompt : s.type === 'sources' ? (s.sources.length ? `Lo nuevo de ${s.sources.length === 1 ? '1 fuente' : `${s.sources.length} fuentes`} de información.` : 'Lo nuevo de todas las fuentes de información activas.') : s.type === 'account' ? `Tus ${s.limit} reels más recientes con sus números, y tu perfil.` : s.type === 'external' ? (s.username === ALL_EXTERNAL ? `Los ${s.limit} reels más recientes de cada cuenta de Inspiración con sus números, y sus perfiles.` : `Los ${s.limit} reels más recientes de @${s.username} con sus números, y su perfil.`) : s.label || `Reel ${s.code}`;

type RunState = AutomationRunStep['state'];
const STATE: Record<RunState, {label: string; dot: string; variant: 'secondary' | 'outline' | 'destructive'}> = {
  pending: {label: 'En espera', dot: 'border-dashed text-muted-foreground', variant: 'outline'},
  running: {label: 'En marcha', dot: 'border-foreground text-foreground', variant: 'secondary'},
  done: {label: 'Terminado', dot: 'border-emerald-500 text-emerald-400', variant: 'outline'},
  stopped: {label: 'Detenido', dot: 'border-muted-foreground text-muted-foreground', variant: 'outline'},
  error: {label: 'Con error', dot: 'border-destructive text-destructive', variant: 'destructive'},
  interrupted: {label: 'Interrumpido', dot: 'border-destructive text-destructive', variant: 'destructive'},
};
const fmtWhen = (d: Date) => d.toLocaleString('es', {weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'});

// The zone the form saves a schedule in (this computer's, the browser's on the web): what its hours mean.
const HERE = localZone();

// "Ver próximas ejecuciones": when this schedule will run, 10 at a time. cloud: Reel Studio en la nube runs it.
function UpcomingRuns({cron, cloud}: {cron: string; cloud?: boolean}) {
  const [open, setOpen] = useState(false);
  const [n, setN] = useState(10);
  const runs = open ? nextRuns(cron, n) : [];
  const year = new Date().getFullYear();
  return (
    <Dialog open={open} onOpenChange={(o) => (setOpen(o), setN(10))}>
      <button type="button" onClick={() => setOpen(true)} className="text-xs font-medium text-foreground underline-offset-4 hover:underline">
        Ver próximas ejecuciones
      </button>
      <DialogContent className="max-w-sm">
        <DialogTitle>Próximas ejecuciones</DialogTitle>
        <DialogDescription>
          Con <code className="font-mono text-xs">{cron}</code>, a la hora de este equipo. {cloud ? 'Corre en Reel Studio en la nube.' : 'Solo corre si Reel Studio está abierto.'}
        </DialogDescription>
        <ol className="flex max-h-[50vh] flex-col overflow-y-auto">
          {runs.map((d, i) => (
            <li key={d.getTime()} className="flex items-baseline gap-3 border-b py-1.5 text-sm last:border-0">
              <span className="w-6 text-right text-xs text-muted-foreground tabular-nums">{i + 1}</span>
              <span className="first-letter:uppercase">{d.toLocaleDateString('es', {weekday: 'long', day: 'numeric', month: 'long', ...(d.getFullYear() !== year ? {year: 'numeric'} : {})})}</span>
              <span className="ml-auto tabular-nums">{d.toLocaleTimeString('es', {hour: '2-digit', minute: '2-digit'})}</span>
            </li>
          ))}
        </ol>
        {runs.length === n && (
          <Button type="button" variant="outline" size="sm" className="justify-self-start" onClick={() => setN((x) => x + 10)}>
            Cargar 10 más
          </Button>
        )}
      </DialogContent>
    </Dialog>
  );
}

// A post's cover. A step only knows its code, so a post without one (or no longer in Mi cuenta) finds out by failing.
function PostThumb({code}: {code: string}) {
  const [missing, setMissing] = useState(false);
  if (missing) return <span className="h-14 w-8 flex-none rounded-sm bg-muted" />;
  return <img src={accountApi.thumb(code)} alt="" loading="lazy" onError={() => setMissing(true)} className="h-14 w-8 flex-none rounded-sm object-cover" />;
}

// One point of a flow: its icon on the line that joins it to the next.
function Point({icon: I, state, last, children}: {icon: LucideIcon; state?: RunState; last?: boolean; children: React.ReactNode}) {
  return (
    <li className="flex gap-3">
      <div className="flex flex-col items-center">
        <span className={cn('flex size-7 flex-none items-center justify-center rounded-full border bg-background text-muted-foreground', state && STATE[state].dot)}>{state === 'running' ? <Loader2 className="size-3.5 animate-spin" /> : <I className="size-3.5" />}</span>
        {!last && <span aria-hidden className="w-px flex-1 bg-border" />}
      </div>
      <div className={cn('min-w-0 flex-1 pt-0.5', !last && 'pb-4')}>{children}</div>
    </li>
  );
}

// A step's number, its kind and, in a run, how it went.
function StepHead({n, type, state}: {n: number; type: AutomationStep['type']; state?: RunState}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-muted-foreground tabular-nums">Paso {n}</span>
      <Badge variant="secondary">{STEP_KINDS[type].label}</Badge>
      {state && state !== 'pending' && <span className="text-xs text-muted-foreground">{STATE[state].label}</span>}
    </div>
  );
}

export function Automations() {
  const {uiRef} = useStudio();
  uiRef.current = {page: 'automations'};
  const confirm = useConfirm();
  const [view, setView] = useState<AutomationsView | null>(null);
  const [err, setErr] = useState('');
  // null: closed; 'new', or the one being edited.
  const [editing, setEditing] = useState<Automation | 'new' | null>(null);
  // The one whose Memoria is open.
  const [memoryOf, setMemoryOf] = useState<string | null>(null);
  const load = useCallback(() => automationsApi.view().then(setView, (e: Error) => setErr(e.message)), []);
  useEffect(() => void load(), [load]);
  useSocket((m) => m.type === 'automations' && void load(), () => void load());
  // The next time to fire stays fresh.
  useEffect(() => {
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [load]);

  const act = (p: Promise<AutomationsView>) => {
    setErr('');
    return p.then(setView, (e: Error) => setErr(e.message));
  };
  const remove = async (a: Automation) => {
    if (await confirm({title: `¿Borrar «${a.name}»?`, description: 'Deja de ejecutarse. Las conversaciones de sus agentes siguen en el historial del chat.', action: 'Borrar', destructive: true})) void act(automationsApi.remove(a.id));
  };
  // A step that spends from his scraper's balance says what it costs first, like Mi cuenta's own button.
  const run = async (a: Automation) => {
    setErr('');
    try {
      for (const s of a.steps) {
        if (s.type === 'agent' || s.type === 'sources') continue;
        const {charge} = await (s.type === 'account'
          ? accountApi.estimate(s.limit)
          : s.type === 'external'
            ? inspirationApi.estimate(s.username === ALL_EXTERNAL ? await allExternal() : s.username, s.limit, 'account')
            : accountApi.refreshCost());
        if (!(await confirm({title: `¿Ejecutar «${a.name}»?`, description: `${STEP_KINDS[s.type].label}: ${stepText(s)} ${charge}.`, action: 'Ejecutar'}))) return;
      }
    } catch (e) {
      return setErr((e as Error).message);
    }
    void act(automationsApi.run(a.id));
  };
  const runOf = (id: string) => view?.runs.find((r) => r.automation === id && r.state === 'running');

  return (
    <main className="mx-auto flex max-w-4xl flex-col gap-6 p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold">Automatizaciones</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Flujos con horario, de este proyecto. Cada paso empieza cuando termina el anterior, y si uno falla el flujo se para.{' '}
            {view?.cloud ? 'Se ejecutan en Reel Studio en la nube a su hora, con los créditos de tu plan; si el servicio está en mantenimiento a esa hora, esa ejecución no se recupera.' : 'Solo se ejecutan con Reel Studio abierto y el Mac encendido y despierto: una hora perdida no se recupera.'}
          </p>
          {view?.elsewhere && (
            <p className="mt-2 flex flex-wrap items-center gap-2 text-sm">
              Se ejecutan en otro equipo.
              <Button variant="outline" size="sm" onClick={() => void syncApi.makePrimary(view.project).then(() => load(), (e: Error) => setErr(e.message))}>
                Ejecutar en este equipo
              </Button>
            </p>
          )}
        </div>
        <Button onClick={() => setEditing('new')} className="flex-none">
          <Plus /> Nueva
        </Button>
      </div>
      {err && <p className="text-sm text-destructive">{err}</p>}
      {!view && !err && <ListSkeleton count={3} />}
      {view && !view.automations.length && (
        <EmptyState icon={CalendarClock} className="rounded-lg py-10" title="Todavía no hay automatizaciones en este proyecto." />
      )}
      {view?.automations.map((a) => {
        const next = a.enabled ? nextRun(a.cron, new Date(), a.tz) : null;
        const current = runOf(a.id);
        // While it runs, the steps it started with and how each one goes.
        const steps: (AutomationStep & {state?: RunState; summary?: string})[] = current?.steps ?? a.steps;
        return (
          <section key={a.id} className="flex flex-col gap-4 rounded-lg border bg-card p-4">
            <div className="flex items-center gap-3">
              <Switch checked={a.enabled} aria-label={`Activar ${a.name}`} onCheckedChange={(enabled) => void act(automationsApi.edit(a.id, {name: a.name, cron: a.cron, steps: a.steps, enabled}))} />
              <h2 className="min-w-0 flex-1 truncate font-medium">{a.name}</h2>
              {current ? (
                <Button variant="outline" size="sm" disabled={current.stopping} onClick={() => void act(automationsApi.stop(current.id))}>
                  <Square /> {current.stopping ? 'Terminando la descarga…' : 'Detener'}
                </Button>
              ) : (
                <Button variant="outline" size="sm" onClick={() => void run(a)}>
                  <Play /> Ejecutar ahora
                </Button>
              )}
              <Button variant="outline" size="sm" title="Las notas que sus agentes dejan de una ejecución a la siguiente" onClick={() => setMemoryOf(a.id)}>
                <BrainCircuit /> Memoria
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon-sm" title="Más opciones" aria-label={`Más opciones de ${a.name}`}>
                    <Ellipsis />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => setEditing(a)}>
                    <Pencil /> Editar
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onSelect={() => void remove(a)}>
                    <Trash2 /> Borrar
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <ol>
              <Point icon={CalendarClock}>
                <p className="text-sm">
                  <code className="text-xs">{a.cron}</code>
                  {a.tz && a.tz !== HERE && <span className="text-muted-foreground"> · hora de {a.tz}</span>}
                  <span className="text-muted-foreground"> · {a.enabled ? (next ? `próxima: ${fmtWhen(next)}` : 'nunca ocurre') : 'desactivada'}</span>
                </p>
              </Point>
              {steps.map((s, i) => (
                <Point key={i} icon={STEP_KINDS[s.type].icon} state={s.state} last={i === steps.length - 1}>
                  <StepHead n={i + 1} type={s.type} state={s.state} />
                  <div className="mt-1 flex items-center gap-3">
                    {s.type === 'post' && <PostThumb code={s.code} />}
                    {s.type === 'external' && (s.username === ALL_EXTERNAL ? <AllAccountsIcon /> : <Avatar account={{username: s.username, avatar: true, profile: null}} />)}
                    <p className="line-clamp-3 min-w-0 flex-1 text-sm whitespace-pre-line">{stepText(s)}</p>
                  </div>
                </Point>
              ))}
            </ol>
          </section>
        );
      })}
      {!!view?.runs.length && <RunHistory runs={view.runs} />}
      {memoryOf && view?.automations.some((a) => a.id === memoryOf) && <MemoryDialog automation={view.automations.find((a) => a.id === memoryOf)!} onClose={() => setMemoryOf(null)} />}
      {editing && <AutomationForm automation={editing === 'new' ? null : editing} cloud={view?.cloud} onClose={() => setEditing(null)} onSaved={setView} />}
    </main>
  );
}

// Historial: the runs, newest first as the view gives them, 10 at a time.
const RUNS_PAGE = 10;
function RunHistory({runs}: {runs: AutomationsView['runs']}) {
  const [page, setPage] = useState(0);
  const last = Math.max(0, Math.ceil(runs.length / RUNS_PAGE) - 1);
  const at = Math.min(page, last); // fewer runs than before: the last page there is
  const shown = runs.slice(at * RUNS_PAGE, (at + 1) * RUNS_PAGE);
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-medium">Historial</h2>
      {shown.map((r) => (
        <RunRow key={r.id} run={r} />
      ))}
      {runs.length > RUNS_PAGE && (
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span className="tabular-nums">
            {at * RUNS_PAGE + 1}–{at * RUNS_PAGE + shown.length} de {runs.length}
          </span>
          <span className="flex gap-1.5">
            <Button type="button" variant="outline" size="xs" disabled={at === 0} onClick={() => setPage(at - 1)}>
              Anterior
            </Button>
            <Button type="button" variant="outline" size="xs" disabled={at >= last} onClick={() => setPage(at + 1)}>
              Siguiente
            </Button>
          </span>
        </div>
      )}
    </section>
  );
}

// Memoria: what an automation's agents keep from one run to the next (server/automation-memory.ts), one entry per
// thing, by kind. Its agents write it on their own through tools/memory.py; here he reads it, adds what they should
// know, corrects it or clears it. It follows every change, theirs too.
const MEMORY_TABS: {kind: MemoryKind; label: string; hint: string; placeholder?: string}[] = [
  {kind: 'note', label: 'Notas', hint: 'Reglas y aprendizajes que valen para todas las ejecuciones. El agente las lee siempre al empezar; las tuyas las sigue como instrucciones.', placeholder: 'Por ejemplo: no repitas un tema tratado en los últimos 30 días.'},
  {kind: 'pending', label: 'Pendientes', hint: 'Por dónde seguir. El agente los ve al empezar y los cierra cuando los resuelve.', placeholder: 'Algo que la próxima ejecución debe retomar.'},
  {kind: 'done', label: 'Hechos', hint: 'Lo que ya se hizo, para no repetirlo, cada uno con su clave. No van enteros al agente: los consulta por clave o palabras antes de hacer algo. Los fijados sí los ve siempre.', placeholder: 'Qué se hizo.'},
  {kind: 'run', label: 'Ejecuciones', hint: 'El resumen de cada ejecución, que anota el studio al terminar. El agente ve las 3 últimas y las fijadas.'},
];
const BY: Record<MemoryEntry['by'], string> = {agent: 'Agente', creator: 'Tú', studio: 'Studio'};
const normText = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const PAGE = 100;

function MemoryDialog({automation: a, onClose}: {automation: Automation & {running: boolean}; onClose: () => void}) {
  const confirm = useConfirm();
  const [entries, setEntries] = useState<MemoryEntry[] | null>(null);
  const [tab, setTab] = useState<MemoryKind>('note');
  const [q, setQ] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [err, setErr] = useState('');
  const load = useCallback(() => automationsApi.memory(a.id).then((m) => setEntries(m.entries), (e: Error) => setErr(e.message)), [a.id]);
  useEffect(() => void load(), [load]);
  useSocket((m) => m.type === 'automations' && void load());
  // Every change answers once it's written; the list comes again from the server.
  const act = (p: Promise<unknown>) => {
    setErr('');
    return p.then(
      () => (void load(), true),
      (e: Error) => (setErr(e.message), false),
    );
  };
  const clear = async () => {
    if (await confirm({title: '¿Vaciar la memoria?', description: `Se borran todas sus entradas: la próxima ejecución de «${a.name}» empieza sin recordar nada de las anteriores.`, action: 'Vaciar', destructive: true})) void act(automationsApi.clearMemory(a.id));
  };
  const words = normText(q).split(/\s+/).filter(Boolean);
  const of = (k: MemoryKind) => (entries ?? []).filter((e) => e.kind === k);
  const current = MEMORY_TABS.find((t) => t.kind === tab)!;
  // Open pending first, oldest first; elsewhere what's pinned, then the newest.
  const list = of(tab)
    .filter((e) => words.every((w) => normText(`${e.key ?? ''} ${e.text}`).includes(w)))
    .sort((x, y) => (tab === 'pending' ? Number(!!x.closed) - Number(!!y.closed) || (x.closed ? y.updated - x.updated : x.created - y.created) : Number(!!y.pinned) - Number(!!x.pinned)));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[90vh] flex-col gap-3 sm:max-w-3xl">
        <DialogTitle>Memoria de «{a.name}»</DialogTitle>
        <DialogDescription>Lo que sus agentes guardan de una ejecución a la siguiente para seguir por donde iban y no repetir lo que ya hicieron. La consultan y la actualizan solos; tú puedes añadir, corregir o borrar.</DialogDescription>
        {err && <p className="text-sm text-destructive">{err}</p>}
        {!entries && !err ? (
          <ListSkeleton count={3} />
        ) : (
          <Tabs value={tab} onValueChange={(v) => (setTab(v as MemoryKind), setShown(PAGE))} className="min-h-0 flex-1 gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <TabsList>
                {MEMORY_TABS.map((t) => (
                  <TabsTrigger key={t.kind} value={t.kind} className="px-3">
                    {t.label} <span className="text-xs text-muted-foreground tabular-nums">{t.kind === 'pending' ? of(t.kind).filter((e) => !e.closed).length : of(t.kind).length}</span>
                  </TabsTrigger>
                ))}
              </TabsList>
              <div className="relative ml-auto min-w-40 flex-1 sm:max-w-56">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input value={q} onChange={(e) => (setQ(e.target.value), setShown(PAGE))} placeholder="Buscar" aria-label="Buscar en la memoria" className="h-8 pl-8 text-sm" />
              </div>
            </div>
            <p className="text-xs text-muted-foreground">{current.hint}</p>
            {current.placeholder && <MemoryAdd key={tab} kind={tab} placeholder={current.placeholder} onAdd={(input) => act(automationsApi.addMemory(a.id, input))} />}
            <ul className="-mx-1 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-1">
              {list.slice(0, shown).map((e) => (
                <MemoryRow key={e.id} entry={e} onChange={(input) => act(automationsApi.editMemory(a.id, e.id, input))} onRemove={() => void act(automationsApi.removeMemory(a.id, e.id))} />
              ))}
              {!list.length && <li className="py-6 text-center text-sm text-muted-foreground">{words.length ? 'Nada coincide.' : 'Nada todavía.'}</li>}
              {list.length > shown && (
                <li>
                  <Button variant="outline" size="sm" onClick={() => setShown((n) => n + PAGE)}>
                    Mostrar {Math.min(PAGE, list.length - shown)} más
                  </Button>
                </li>
              )}
            </ul>
          </Tabs>
        )}
        <div className="flex items-center gap-2 border-t pt-3">
          <span className="mr-auto text-xs text-muted-foreground">{entries?.length ? `${entries.length} entradas` : 'Vacía'}</span>
          {!!entries?.length && (
            <Button variant="ghost" size="sm" className="text-destructive" onClick={() => void clear()}>
              <Trash2 /> Vaciar memoria
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function MemoryAdd({kind, placeholder, onAdd}: {kind: MemoryKind; placeholder: string; onAdd: (input: MemoryInput) => Promise<boolean>}) {
  const [text, setText] = useState('');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const add = () => {
    setBusy(true);
    void onAdd({kind, text, ...(kind === 'done' && key.trim() ? {key} : {})}).then((ok) => {
      setBusy(false);
      if (ok) setText(''), setKey('');
    });
  };
  return (
    <div className="flex flex-col gap-2 rounded-md border p-2">
      <Textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} aria-label="Nueva entrada" className="min-h-14 resize-none border-0 p-1 text-sm shadow-none focus-visible:ring-0" />
      <div className="flex items-center gap-2">
        {kind === 'done' && <Input value={key} onChange={(e) => setKey(e.target.value)} placeholder="Clave: un slug, un tema, una URL" aria-label="Clave" className="h-8 flex-1 text-sm" />}
        <Button size="sm" className="ml-auto" disabled={!text.trim() || busy} onClick={add}>
          {busy ? <Loader2 className="animate-spin" /> : <Plus />} Añadir
        </Button>
      </div>
    </div>
  );
}

function MemoryRow({entry: e, onChange, onRemove}: {entry: MemoryEntry; onChange: (input: MemoryInput) => Promise<boolean>; onRemove: () => void}) {
  const [draft, setDraft] = useState<{text: string; key: string} | null>(null);
  const save = () => void onChange({text: draft!.text, ...(e.kind === 'done' ? {key: draft!.key} : {})}).then((ok) => ok && setDraft(null));
  return (
    <li className={cn('group rounded-md border px-3 py-2', e.closed && 'opacity-60')}>
      {draft ? (
        <div className="flex flex-col gap-2">
          <Textarea value={draft.text} onChange={(x) => setDraft({...draft, text: x.target.value})} aria-label="Texto" className="min-h-20 text-sm" autoFocus />
          {e.kind === 'done' && <Input value={draft.key} onChange={(x) => setDraft({...draft, key: x.target.value})} placeholder="Clave" aria-label="Clave" className="h-8 text-sm" />}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setDraft(null)}>
              Cancelar
            </Button>
            <Button size="sm" disabled={!draft.text.trim()} onClick={save}>
              <Check /> Guardar
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            {e.key && <p className="mb-0.5 truncate font-mono text-xs font-medium">{e.key}</p>}
            <p className={cn('text-sm whitespace-pre-line', e.closed && 'line-through')}>{e.text}</p>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
              {e.pinned && (
                <span className="flex items-center gap-1 text-foreground">
                  <Pin className="size-3" /> Fijado
                </span>
              )}
              <span>{BY[e.by]}</span>
              <span>{e.kind === 'run' ? new Date(e.created).toLocaleString('es', {day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'}) : fmtAgo(e.updated)}</span>
              {e.closed && <span>Resuelto {fmtAgo(e.closed)}</span>}
            </p>
          </div>
          <div className="flex flex-none items-center opacity-60 group-hover:opacity-100">
            {e.kind === 'pending' && (
              <Button variant="ghost" size="icon-sm" title={e.closed ? 'Abrir otra vez' : 'Marcar como resuelto'} aria-label={e.closed ? 'Abrir otra vez' : 'Marcar como resuelto'} onClick={() => void onChange({closed: !e.closed})}>
                {e.closed ? <RotateCcw /> : <CircleCheck />}
              </Button>
            )}
            {(e.kind === 'done' || e.kind === 'run') && (
              <Button variant="ghost" size="icon-sm" title={e.pinned ? 'Dejar de fijar' : 'Fijar: el agente lo verá siempre al empezar'} aria-label={e.pinned ? 'Dejar de fijar' : 'Fijar'} onClick={() => void onChange({pinned: !e.pinned})}>
                {e.pinned ? <PinOff /> : <Pin />}
              </Button>
            )}
            <Button variant="ghost" size="icon-sm" title="Editar" aria-label="Editar" onClick={() => setDraft({text: e.text, key: e.key ?? ''})}>
              <Pencil />
            </Button>
            <Button variant="ghost" size="icon-sm" title="Borrar" aria-label="Borrar" onClick={onRemove}>
              <Trash2 />
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

function RunRow({run: r}: {run: AutomationRun}) {
  const {setOpen} = useStudio();
  const [open, setRowOpen] = useState(r.state === 'running');
  const state = STATE[r.state];
  // In the side panel, where its conversation stays as a tab.
  // Its conversation: in the general one, or in the video it made (it moved there).
  const show = (chat: string, video?: string) =>
    chatApi.open(video ?? '_general', chat).then(() => {
      if (video) location.hash = `#/reel/${video}`;
      setOpen(true);
    }, () => {});
  return (
    <div className="rounded-md border text-sm">
      <button onClick={() => setRowOpen(!open)} aria-expanded={open} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-left hover:bg-muted/50">
        <Badge variant={state.variant}>
          {r.state === 'running' && <Loader2 className="animate-spin" />}
          {state.label}
        </Badge>
        <span className="min-w-0 flex-1 truncate font-medium">{r.name}</span>
        {/* The flow at a glance; the same in words when it's open. */}
        <span aria-hidden className="flex items-center">
          {r.steps.map((s, i) => {
            const I = STEP_KINDS[s.type].icon;
            return (
              <span key={i} className="flex items-center">
                {i > 0 && <span className="h-px w-2 bg-border" />}
                <span title={`Paso ${i + 1}: ${STEP_KINDS[s.type].label} · ${STATE[s.state].label}`} className={cn('flex size-5 items-center justify-center rounded-full border', STATE[s.state].dot)}>
                  {s.state === 'running' ? <Loader2 className="size-3 animate-spin" /> : <I className="size-3" />}
                </span>
              </span>
            );
          })}
        </span>
        <span className="text-xs text-muted-foreground">
          {r.trigger === 'manual' ? 'A mano · ' : ''}
          {fmtAgo(r.started)}
        </span>
        <ChevronDown className={cn('size-4 flex-none text-muted-foreground transition-transform', open && 'rotate-180')} />
      </button>
      {r.error && <p className="px-3 pb-2 text-xs text-destructive">{r.error}</p>}
      {open && (
        <ol className="border-t px-3 py-3">
          {r.steps.map((s, i) => (
            <Point key={i} icon={STEP_KINDS[s.type].icon} state={s.state} last={i === r.steps.length - 1}>
              <StepHead n={i + 1} type={s.type} state={s.state} />
              <p className="mt-1 line-clamp-2 text-sm whitespace-pre-line text-muted-foreground">{stepText(s)}</p>
              {s.summary && <p className="mt-1 line-clamp-4 text-sm whitespace-pre-line">{s.summary}</p>}
              {!!s.videos?.length && (
                <p className="mt-1 text-sm">
                  Videos creados:{' '}
                  {s.videos.map((v, j) => (
                    <span key={v}>
                      {j > 0 && ', '}
                      <a className="underline" href={`#/reel/${v}`}>{v}</a>
                    </span>
                  ))}
                </p>
              )}
              {s.chat && (
                <Button variant="outline" size="xs" className="mt-1.5" onClick={() => void show(s.chat!, s.video)}>
                  <MessageSquare /> Ver conversación
                </Button>
              )}
            </Point>
          ))}
        </ol>
      )}
    </div>
  );
}

// An agent step's CLI, model and effort. Radix's Select can't hold '': the CLI's default model/effort go as DEFAULT.
const DEFAULT = '__default';
type AgentStep = Extract<AutomationStep, {type: 'agent' | 'sources'}>;
// A step that doesn't say yet: the agent in Ajustes, with what a new conversation starts on.
const withAgent = <T extends AgentStep>(s: T, agents: AutomationAgent[]): T => {
  if (s.agent) return s;
  const d = agents.find((x) => x.default) ?? agents[0];
  return d ? {...s, agent: d.id, model: d.choice.model, effort: d.choice.effort} : s;
};
function AgentStepFields<T extends AgentStep>({n, step, agents, onChange}: {n: number; step: T; agents: AutomationAgent[] | null; onChange: (s: T) => void}) {
  if (!agents) return null;
  const cli = agents.find((x) => x.id === step.agent);
  const model = cli?.models.find((x) => x.id === step.model) ?? cli?.models[0];
  const pickAgent = (id: string) => {
    const x = agents.find((y) => y.id === id)!;
    onChange({...step, agent: x.id, model: x.choice.model, effort: x.choice.effort});
  };
  const pickModel = (id: string) => {
    const m = cli!.models.find((x) => (x.id || DEFAULT) === id)!;
    onChange({...step, model: m.id, effort: m.efforts.includes('medium') ? 'medium' : ''});
  };
  const label = 'text-xs text-muted-foreground';
  return (
    <div className="mt-2 grid gap-2 sm:grid-cols-3">
      <div className="flex flex-col gap-1">
        <span className={label}>Agente</span>
        <Select value={step.agent} onValueChange={pickAgent}>
          <SelectTrigger size="sm" className="w-full" aria-label={`Agente del paso ${n}`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {agents.map((x) => (
              <SelectItem key={x.id} value={x.id} disabled={!x.ready && x.id !== step.agent}>
                <AgentLogo agent={x.id} className="size-3.5" /> {x.label}
                {x.default && <span className="text-muted-foreground">· por defecto</span>}
                {!x.ready && <span className="text-muted-foreground">· sin sesión</span>}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {cli && cli.models.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className={label}>Modelo</span>
          <Select value={(model?.id ?? '') || DEFAULT} onValueChange={pickModel}>
            <SelectTrigger size="sm" className="w-full" aria-label={`Modelo del paso ${n}`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {cli.models.map((x) => (
                <SelectItem key={x.id || DEFAULT} value={x.id || DEFAULT}>
                  {x.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      {model && model.efforts.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className={label}>Esfuerzo</span>
          <Select value={step.effort || DEFAULT} onValueChange={(e) => onChange({...step, effort: e === DEFAULT ? '' : e})}>
            <SelectTrigger size="sm" className="w-full" aria-label={`Esfuerzo del paso ${n}`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={DEFAULT}>Por defecto{model.defaultEffort ? ` (${EFFORT_LABELS[model.defaultEffort] ?? model.defaultEffort})` : ''}</SelectItem>
              {model.efforts.map((e) => (
                <SelectItem key={e} value={e}>
                  {EFFORT_LABELS[e] ?? e}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
    </div>
  );
}

function AccountStepFields({n, limit, onChange, label = 'Reels a actualizar'}: {n: number; limit: number; onChange: (limit: number) => void; label?: string}) {
  const valid = Number.isInteger(limit) && limit >= 1 && limit <= MAX_ACCOUNT_REELS;
  const id = `automation-step-${n}-reels`;
  return (
    <div className="mt-2 flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <Label htmlFor={id}>{label}</Label>
        <Input id={id} type="number" min={1} max={MAX_ACCOUNT_REELS} value={Number.isNaN(limit) ? '' : limit} onChange={(e) => onChange(e.target.valueAsNumber)} className="w-24" />
      </div>
      {!valid && <p className="text-xs text-destructive">De 1 a {MAX_ACCOUNT_REELS} reels.</p>}
    </div>
  );
}

const PICKER_PAGE = 12;
const fmtCount = (n: number | null) => (n === null ? '—' : n.toLocaleString('es'));

// Its own dialog: the reels loaded in Mi cuenta, newest first, to choose one. Choosing closes it.
function PostPicker({current, onPick, onClose}: {current: string; onPick: (code: string) => void; onClose: () => void}) {
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const [list, setList] = useState<OwnReelList | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    const t = setTimeout(() => {
      setQ(typed.trim());
      setPage(0);
    }, 300);
    return () => clearTimeout(t);
  }, [typed]);
  useEffect(() => {
    let live = true;
    accountApi.list({q, page, size: PICKER_PAGE, sort: 'posted', desc: true}).then(
      (l) => live && setList(l),
      (e: Error) => live && setErr(e.message),
    );
    return () => {
      live = false;
    };
  }, [q, page]);
  const last = list ? Math.max(0, Math.ceil(list.total / PICKER_PAGE) - 1) : 0;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex h-[85vh] flex-col sm:max-w-2xl">
        <DialogTitle>Elegir post</DialogTitle>
        <DialogDescription>Los reels cargados en Mi cuenta. Si falta alguno, descárgalo allí primero.</DialogDescription>
        <div className="relative">
          <Search className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Buscar en sus textos" aria-label="Buscar post" className="pl-8" />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {err && <p className="text-sm text-destructive">{err}</p>}
          {!list && !err && <Loader2 className="size-5 animate-spin text-muted-foreground" />}
          {list && !list.rows.length && <p className="p-6 text-center text-sm text-muted-foreground">{q ? 'Ningún post con esa búsqueda.' : 'Mi cuenta aún no tiene reels cargados: descárgalos allí primero.'}</p>}
          <ul className="flex flex-col gap-1">
            {list?.rows.map((r) => (
              <li key={r.code}>
                <PostRow reel={r} selected={r.code === current} onClick={() => onPick(r.code)} />
              </li>
            ))}
          </ul>
        </div>
        {list && list.total > PICKER_PAGE && (
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="tabular-nums">
              {page * PICKER_PAGE + 1}–{page * PICKER_PAGE + list.rows.length} de {list.total}
            </span>
            <span className="flex gap-1.5">
              <Button type="button" variant="outline" size="xs" disabled={page === 0} onClick={() => setPage(page - 1)}>
                Anterior
              </Button>
              <Button type="button" variant="outline" size="xs" disabled={page >= last} onClick={() => setPage(page + 1)}>
                Siguiente
              </Button>
            </span>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function PostRow({reel: r, selected, onClick}: {reel: OwnReel; selected: boolean; onClick: () => void}) {
  return (
    <button type="button" onClick={onClick} aria-pressed={selected} className={cn('flex w-full items-center gap-3 rounded-md p-2 text-left hover:bg-muted', selected && 'bg-muted')}>
      {r.thumb ? <img src={accountApi.thumb(r.code)} alt="" loading="lazy" className="h-14 w-8 flex-none rounded-sm object-cover" /> : <span className="h-14 w-8 flex-none rounded-sm bg-muted" />}
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-sm">{r.caption.trim() || 'Sin texto'}</span>
        <span className="mt-0.5 block text-xs text-muted-foreground tabular-nums">
          {r.posted ? `${new Date(r.posted).toLocaleDateString('es', {day: 'numeric', month: 'short', year: 'numeric'})} · ` : ''}
          {fmtCount(r.views)} vistas · {fmtCount(r.likes)} me gusta · {fmtCount(r.comments)} comentarios
        </span>
      </span>
      {selected && <Check className="size-4 flex-none" />}
    </button>
  );
}

// The post a step points to, as Mi cuenta has it now.
function PostStepFields({code, onChange}: {code: string; onChange: (code: string) => void}) {
  const [picking, setPicking] = useState(false);
  const [found, setFound] = useState<{reel?: OwnReel; error?: string}>({});
  useEffect(() => {
    if (!code) return setFound({});
    let live = true;
    accountApi.reel(code).then(
      ({reel}) => live && setFound({reel}),
      () => live && setFound({error: 'Ese post ya no está en Mi cuenta: elige otro.'}),
    );
    return () => {
      live = false;
    };
  }, [code]);
  return (
    <div className="mt-2 flex flex-col gap-1.5">
      {found.reel && (
        <div className="flex items-center gap-3 rounded-md border p-2">
          {found.reel.thumb ? <img src={accountApi.thumb(found.reel.code)} alt="" className="h-14 w-8 flex-none rounded-sm object-cover" /> : <span className="h-14 w-8 flex-none rounded-sm bg-muted" />}
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2 text-sm">{found.reel.caption.trim() || 'Sin texto'}</span>
            <span className="mt-0.5 block text-xs text-muted-foreground tabular-nums">{fmtCount(found.reel.views)} vistas ahora</span>
          </span>
        </div>
      )}
      <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => setPicking(true)}>
        <Clapperboard /> {code ? 'Cambiar post' : 'Elegir post'}
      </Button>
      {found.error && <p className="text-xs text-destructive">{found.error}</p>}
      {picking && (
        <PostPicker
          current={code}
          onClose={() => setPicking(false)}
          onPick={(picked) => {
            onChange(picked);
            setPicking(false);
          }}
        />
      )}
    </div>
  );
}

function ExternalRow({account: x}: {account: InspirationAccount}) {
  return (
    <>
      <Avatar account={x} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">@{x.username}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {x.fullName ? `${x.fullName} · ` : ''}
          {x.reels} reels cargados
          {x.profile?.followers != null ? ` · ${fmtCount(x.profile.followers)} seguidores` : ''}
        </span>
      </span>
    </>
  );
}

// "Todas": every scanned account when the step runs, as one string for the scraper's estimate.
const allExternal = () =>
  inspirationApi.status().then((s) => {
    const us = s.accounts.filter((x) => x.followed).map((x) => `@${x.username}`);
    if (!us.length) throw new Error('Inspiración no tiene cuentas escaneadas');
    return us.join(' ');
  });

function AllAccountsIcon() {
  return (
    <div className="grid size-12 flex-none place-items-center rounded-full border bg-muted text-muted-foreground">
      <Users className="size-5" />
    </div>
  );
}

// count: the scanned accounts now (null: loading); the reels add up, one limit per account.
function AllAccountsRow({count, limit}: {count: number | null; limit: number}) {
  return (
    <>
      <AllAccountsIcon />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">Todas las cuentas</p>
        <p className="text-xs text-muted-foreground">
          {count == null ? 'Las cuentas escaneadas cuando se ejecute' : `Hoy ${count === 1 ? '1 cuenta' : `${count} cuentas`}: hasta ${count * limit} reels por ejecución`}; las que escanees después entran solas.
        </p>
      </div>
    </>
  );
}

// The Inspiración account a step points to, chosen in its own dialog like a post. The accounts come from the page's own
// list, so one that isn't there yet is scanned in Inspiración first.
function ExternalStepFields({n, step, onChange}: {n: number; step: Extract<AutomationStep, {type: 'external'}>; onChange: (step: AutomationStep) => void}) {
  const [picking, setPicking] = useState(false);
  const [accounts, setAccounts] = useState<InspirationAccount[] | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    inspirationApi.status().then((s) => setAccounts(s.accounts.filter((x) => x.followed)), (e: Error) => setErr(e.message));
  }, []);
  const all = step.username === ALL_EXTERNAL;
  const chosen = accounts?.find((x) => x.username === step.username);
  const choose = (username: string) => {
    onChange({...step, username});
    setPicking(false);
  };
  return (
    <div className="mt-2 flex flex-col gap-1.5">
      {(chosen || all) && (
        <div className="flex items-center gap-3 rounded-md border p-2">
          {all ? <AllAccountsRow count={accounts?.length ?? null} limit={step.limit} /> : <ExternalRow account={chosen!} />}
        </div>
      )}
      <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => setPicking(true)}>
        <Sparkles /> {step.username ? 'Cambiar cuenta' : 'Elegir cuenta'}
      </Button>
      {accounts && step.username && !chosen && !all && <p className="text-xs text-destructive">@{step.username} ya no está en Inspiración: elige otra.</p>}
      <AccountStepFields n={n} limit={step.limit} onChange={(limit) => onChange({...step, limit})} label={all ? 'Reels por cuenta' : undefined} />
      {picking && (
        <Dialog open onOpenChange={(o) => !o && setPicking(false)}>
          <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-xl">
            <DialogTitle>Elegir cuenta</DialogTitle>
            <DialogDescription>Las cuentas escaneadas en Inspiración. Si falta alguna, escanéala allí primero.</DialogDescription>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {err && <p className="text-sm text-destructive">{err}</p>}
              {!accounts && !err && <Loader2 className="size-5 animate-spin text-muted-foreground" />}
              {accounts && !accounts.length && <p className="p-6 text-center text-sm text-muted-foreground">Inspiración aún no tiene cuentas: escanea alguna allí primero.</p>}
              <ul className="flex flex-col gap-1">
                {!!accounts?.length && (
                  <li>
                    <button type="button" aria-pressed={all} className={cn('flex w-full items-center gap-3 rounded-md p-2 text-left hover:bg-muted', all && 'bg-muted')} onClick={() => choose(ALL_EXTERNAL)}>
                      <AllAccountsRow count={accounts.length} limit={step.limit} />
                      {all && <Check className="size-4 flex-none" />}
                    </button>
                  </li>
                )}
                {accounts?.map((x) => (
                  <li key={x.username}>
                    <button
                      type="button"
                      aria-pressed={x.username === step.username}
                      className={cn('flex w-full items-center gap-3 rounded-md p-2 text-left hover:bg-muted', x.username === step.username && 'bg-muted')}
                      onClick={() => choose(x.username)}
                    >
                      <ExternalRow account={x} />
                      {x.username === step.username && <Check className="size-4 flex-none" />}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

// Which Fuentes de información a step extracts: all the active ones (none chosen), or some.
function SourcesStepFields({n, chosen, onChange}: {n: number; chosen: string[]; onChange: (ids: string[]) => void}) {
  const [view, setView] = useState<SourcesView | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => void sourcesApi.view().then(setView, (e: Error) => setErr(e.message)), []);
  if (err) return <p className="mt-2 text-xs text-destructive">{err}</p>;
  if (!view) return null;
  if (!view.sources.length)
    return (
      <p className="mt-2 text-xs text-muted-foreground">
        Todavía no hay fuentes: créalas en{' '}
        <a href="#/fuentes" className="underline underline-offset-2">
          Fuentes de información
        </a>
        .
      </p>
    );
  const gone = chosen.filter((id) => !view.sources.some((x) => x.id === id));
  const toggle = (id: string, on: boolean) => onChange(on ? [...chosen, id] : chosen.filter((x) => x !== id));
  return (
    <div className="mt-2 flex flex-col gap-1.5" role="group" aria-label={`Fuentes del paso ${n}`}>
      <label className="flex items-center gap-2 text-sm">
        <Switch checked={!chosen.length} onCheckedChange={(all) => onChange(all ? [] : view.sources.filter((x) => x.enabled).map((x) => x.id))} />
        Todas las activas{!chosen.length && <span className="text-xs text-muted-foreground">· {view.sources.filter((x) => x.enabled).length} ahora</span>}
      </label>
      {chosen.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {view.sources.map((x) => {
            const on = chosen.includes(x.id);
            return (
              <Button key={x.id} type="button" variant={on ? 'secondary' : 'outline'} size="xs" aria-pressed={on} onClick={() => toggle(x.id, !on)}>
                {on && <Check />} {x.name}
              </Button>
            );
          })}
        </div>
      )}
      {gone.length > 0 && <p className="text-xs text-destructive">{gone.length === 1 ? 'Una fuente elegida ya no existe' : `${gone.length} fuentes elegidas ya no existen`}: se salta{gone.length === 1 ? '' : 'n'}.</p>}
    </div>
  );
}

// The schedule: the cron, when it runs next and its shortcuts. IA first: the field and shortcuts give way to one input
// where he says when in words; the agent writes the cron, and they come back with it set and a line on what it does.
function CronField({cron, onCron, next, cloud}: {cron: string; onCron: (cron: string) => void; next: Date | null; cloud?: boolean}) {
  const [ai, setAi] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [note, setNote] = useState<{cron: string; text: string} | null>(null);
  // Cancelling, even mid-conversion, goes back to the cron as it was: an answer that arrives later is dropped.
  const turn = useRef(0);
  const convert = async () => {
    if (!text.trim() || busy) return;
    const mine = ++turn.current;
    setBusy(true);
    setErr('');
    try {
      const r = await automationsApi.cron(text);
      if (mine !== turn.current) return;
      onCron(r.cron);
      setNote({cron: r.cron, text: r.note});
      setAi(false);
    } catch (e) {
      if (mine === turn.current) setErr((e as Error).message.replace(/^./, (c) => c.toUpperCase()));
    } finally {
      if (mine === turn.current) setBusy(false);
    }
  };
  const cancel = () => {
    turn.current++;
    setBusy(false);
    setErr('');
    setAi(false);
  };
  if (ai)
    return (
      <>
        <Label htmlFor="automation-cron-ai" className="flex items-center gap-1.5">
          <Sparkles className="size-3.5" /> Horario, en tus palabras
        </Label>
        <div className="flex gap-1.5">
          <Input
            id="automation-cron-ai"
            autoFocus
            value={text}
            maxLength={300}
            disabled={busy}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              void convert();
            }}
            placeholder="Martes y jueves a las 7 de la noche"
          />
          <Button type="button" disabled={busy || !text.trim()} onClick={() => void convert()}>
            {busy ? <Loader2 className="animate-spin" /> : <Sparkles />} {busy ? 'Convirtiendo…' : 'Convertir'}
          </Button>
          <Button type="button" variant="ghost" onClick={cancel}>
            Cancelar
          </Button>
        </div>
        <p className={err ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>{err || 'La IA escribe el cron, en la hora de este equipo.'}</p>
      </>
    );
  return (
    <>
      <Label htmlFor="automation-cron">Horario (cron)</Label>
      <Input id="automation-cron" value={cron} onChange={(e) => onCron(e.target.value)} className="font-mono" aria-describedby="automation-cron-next" />
      <p id="automation-cron-next" className={next ? 'text-xs text-muted-foreground' : 'text-xs text-destructive'}>
        {next ? `Próxima: ${fmtWhen(next)}` : 'Expresión no válida o que nunca ocurre. Son cinco campos: minuto, hora, día, mes y día de la semana.'}
        {next && (
          <>
            {' · '}
            <UpcomingRuns cron={cron} cloud={cloud} />
          </>
        )}
      </p>
      {note?.cron === cron && note.text && (
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <Sparkles className="mt-0.5 size-3 flex-none" /> {note.text}
        </p>
      )}
      <div className="flex flex-wrap gap-1.5">
        <Button type="button" variant="outline" size="xs" onClick={() => (setAi(true), setErr(''))} title="Dilo con tus palabras y la IA escribe el cron">
          <Sparkles /> IA
        </Button>
        {PRESETS.map((p) => (
          <Button key={p.cron} type="button" variant="outline" size="xs" onClick={() => onCron(p.cron)}>
            {p.label}
          </Button>
        ))}
      </div>
    </>
  );
}

function AutomationForm({automation: a, cloud, onClose, onSaved}: {automation: Automation | null; cloud?: boolean; onClose: () => void; onSaved: (v: AutomationsView) => void}) {
  const [name, setName] = useState(a?.name ?? '');
  const [cron, setCron] = useState(a?.cron ?? '0 9 * * *');
  const [steps, setSteps] = useState<AutomationStep[]>(a?.steps ?? [STEP_KINDS.agent.blank]);
  // The CLIs a step can run on; agent steps that don't say yet show (and save) the one in Ajustes.
  const [agents, setAgents] = useState<AutomationAgent[] | null>(null);
  useEffect(() => void automationsApi.agents().then(setAgents, () => setAgents([])), []);
  useEffect(() => {
    if (agents?.length && steps.some((s) => (s.type === 'agent' || s.type === 'sources') && !s.agent)) setSteps((all) => all.map((s) => (s.type === 'agent' || s.type === 'sources' ? withAgent(s, agents) : s)));
  }, [agents, steps]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const next = nextRun(cron);
  const stepReady = (s: AutomationStep) => (s.type === 'agent' ? !!s.prompt.trim() : s.type === 'sources' ? true : s.type === 'post' ? !!s.code : (s.type === 'account' || !!s.username) && Number.isInteger(s.limit) && s.limit >= 1 && s.limit <= MAX_ACCOUNT_REELS);
  // What's missing, said next to Guardar so a greyed-out button isn't a riddle.
  const missing = !name.trim() ? 'Ponle un nombre' : !next ? 'Revisa el horario' : !steps.length ? 'Añade un paso' : !steps.every(stepReady) ? `Completa el paso ${steps.findIndex((s) => !stepReady(s)) + 1}` : '';
  const ready = !missing;
  const setStep = (i: number, step: AutomationStep) => setSteps((all) => all.map((s, j) => (j === i ? step : s)));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setErr('');
    // Its hours are this computer's: the zone goes with it (the one who runs it may be elsewhere).
    const input: AutomationInput = {name, cron, ...(HERE ? {tz: HERE} : {}), enabled: a?.enabled ?? true, steps};
    try {
      onSaved(await (a ? automationsApi.edit(a.id, input) : automationsApi.add(input)));
      onClose();
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogTitle>{a ? 'Editar automatización' : 'Nueva automatización'}</DialogTitle>
        <DialogDescription>Nadie estará delante: los agentes no podrán preguntarte nada, así que diles todo lo que necesiten saber.</DialogDescription>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="automation-name">Nombre</Label>
            <Input id="automation-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Ideas de los lunes" />
          </div>
          <ol>
            <Point icon={CalendarClock}>
              <div className="flex flex-col gap-1.5">
                <CronField cron={cron} onCron={setCron} next={next} cloud={cloud} />
              </div>
            </Point>
            {steps.map((s, i) => (
              <Point key={i} icon={STEP_KINDS[s.type].icon}>
                <div className="flex items-center justify-between gap-2">
                  <StepHead n={i + 1} type={s.type} />
                  <Button type="button" variant="ghost" size="icon-sm" title="Quitar paso" aria-label={`Quitar el paso ${i + 1}`} onClick={() => setSteps((all) => all.filter((_, j) => j !== i))}>
                    <X />
                  </Button>
                </div>
                {s.type === 'agent' ? (
                  <>
                    <AgentStepFields n={i + 1} step={s} agents={agents} onChange={(step) => setStep(i, step)} />
                    <Textarea className="mt-2" value={s.prompt} rows={3} aria-label={`Prompt del paso ${i + 1}`} onChange={(e) => setStep(i, {...s, prompt: e.target.value})} placeholder={i ? 'Toma 2 ideas de cada vertical y conviértelas en videos, una a una' : 'Crea 1 idea en cada vertical'} />
                  </>
                ) : s.type === 'sources' ? (
                  <>
                    <AgentStepFields n={i + 1} step={s} agents={agents} onChange={(step) => setStep(i, step)} />
                    <SourcesStepFields n={i + 1} chosen={s.sources} onChange={(ids) => setStep(i, {...s, sources: ids})} />
                  </>
                ) : s.type === 'post' ? (
                  <PostStepFields code={s.code} onChange={(code) => setStep(i, {type: 'post', code, label: ''})} />
                ) : s.type === 'external' ? (
                  <ExternalStepFields n={i + 1} step={s} onChange={(step) => setStep(i, step)} />
                ) : (
                  <AccountStepFields n={i + 1} limit={s.limit} onChange={(limit) => setStep(i, {type: 'account', limit})} />
                )}
              </Point>
            ))}
            <Point icon={Plus} last>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="outline" size="sm">
                    Añadir paso <ChevronDown />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-80">
                  {Object.values(STEP_KINDS).map((k) => (
                    <DropdownMenuItem key={k.label} className="items-start" onSelect={() => setSteps((all) => [...all, k.blank])}>
                      <k.icon className="mt-0.5" />
                      <span className="flex flex-col">
                        <span className="font-medium">{k.label}</span>
                        <span className="text-xs text-muted-foreground">{k.description}</span>
                      </span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </Point>
          </ol>
          {err && <p className="text-sm text-destructive">{err}</p>}
          <div className="flex items-center justify-end gap-2">
            {missing && <span className="mr-auto text-xs text-muted-foreground">{missing} para guardar.</span>}
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancelar
            </Button>
            <Button type="submit" disabled={!ready || busy}>
              {busy && <Loader2 className="animate-spin" />} Guardar
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
