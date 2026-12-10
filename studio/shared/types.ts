// The shapes that travel between the server (server/) and the UI (src/). Both import them from here,
// so `npm run typecheck` catches a field changed on one side and not the other.

/* ───── Reels ───── */

// How far the video is from done, judged from the reel's files. note says why a step that was done
// no longer counts (e.g. the script changed after the voice).
export type StepKey = 'guion' | 'voz' | 'sonido' | 'render' | 'textos' | 'laminas' | 'caption';
export type ProgressStep = {key: StepKey; label: string; done: boolean; note?: string};
export type Version = {name: string; url: string; size: number; mtime: number};
export type Word = {w: string; s: number; e: number};
export type Act = {name: string; start: number | null; end: number | null};
export type BoardGroup = {name: string; images: string[]; mtime: number};
// Script structure: each part of the script starts at a line tagged with its beat. Kept in
// audio/beats.json, outside vo.txt (that text goes to the TTS as-is). `line` is the text of the line
// where the part starts, so the tag finds its line again after edits elsewhere.
export const BEAT_TAGS = ['hook', 'contexto', 'rehook', 'desarrollo', 'ejemplo', 'payoff', 'cta', 'cierre'] as const;
export type BeatTag = (typeof BEAT_TAGS)[number];
export type Beat = {tag: BeatTag; line: string};


// What a publication in the Biblioteca is. Both live in projects/<id>/videos/<slug>/ (one namespace of slugs, so a
// carousel and a video never share a name, a conversation or a file URL); kind.txt says "carousel", and a folder
// without it is a video (every video made before carousels existed).
export const PUBLICATION_KINDS = ['video', 'carousel'] as const;
export type PublicationKind = (typeof PUBLICATION_KINDS)[number];

export type ReelSummary = {
  slug: string;
  kind: PublicationKind;
  slideCount: number | null; // carousels: slides in carousel.json; null for videos
  title: string | null; // title.txt, named from the first message
  style: StyleRef | null; // style.txt (an id in styles/), or the default style
  videoFormat: ReelFormatRef | null; // format.txt (an id in formats/), or the default format
  hook: string;
  progress: ProgressStep[];
  latest: Version | null;
  versionCount: number;
  thumb: string | null; // the card's picture: out/miniatura.* (the cover), else a board still, else a cutout
  created: number; // ms: created.txt, written when the video was made (estimated once for older ones)
  updated: number;
  words: number;
  seconds: number; // estimated at the video's voice pace
  voice: VoiceRef | null; // the voice that narrates it (the global one, or its own voice.json)
  pace: number; // spoken words per second with that voice
  instagram: PostedReel | null; // the reel it was posted as, if Mi cuenta has it
  release: ReelRelease | null; // where it stands on Instagram (the card's line under its hook); null: not finished yet
};

// What the Biblioteca on the web needs besides the list (server/library-report.ts): the models a review can run on and
// the formats a video can be. And one video's page there: its detail and, for a video, its two reviews.
export type LibraryExtras = {checkModels: CheckModels; formats: ReelFormat[]};
export type ReelPage = {reel: ReelDetail | CarouselDetail; checks: {audience: ScriptCheckState; hook: HookCheckState} | null};

// In the detail, words is the timed VO (src/words.json), not the summary's word count.
// A video on its way out: sent and on its way (publishing), waiting for its time (scheduled, at), out (published, at:
// when, null if Mi cuenta doesn't know) or rendered and not sent yet (ready). From publicaciones.json and Mi cuenta.
export type ReelRelease = {state: 'publishing' | 'scheduled' | 'published' | 'ready'; at: string | null};
export type ReelDetail = Omit<ReelSummary, 'words'> & {
  script: string;
  beats: Beat[];
  words: Word[];
  voiceStale: boolean;
  hasVoice: boolean;
  acts: Act[];
  versions: Version[];
  cutouts: {name: string; url: string}[];
  boards: BoardGroup[];
  credits: string;
  caption: string;
  automation: string; // automatizacion.json as it is on disk: the comment-to-DM automation (ManyChat, InstantDM)
  thumbnail: {url: string; mtime: number} | null; // out/miniatura.png (./thumb.sh renders it): the cover posted with the reel
  previewEntry: string | null;
  format: Format | null; // src/format.json; null in videos made before it existed (1080×1920 at 30 fps in their Root.tsx)
  footage: FootageClip[]; // footage/: his own recording, for formats with footage
};

/* ───── Carousels (kind.txt "carousel": carousel.json, src/slides/<id>.tsx, out/vN/) ───── */

// A slide as carousel.json has it: its id never changes when it moves (comments and versions point at it).
export type CarouselSlideEntry = {id: string; title: string; text: string; notes?: string};
// A slide of the draft (carousel.json, in its order) with the newest picture rendered of it. stale: its source or text
// changed since that picture. source: src/slides/<id>.tsx exists.
export type CarouselSlide = CarouselSlideEntry & {image: {version: string; url: string; stale: boolean} | null; source: boolean};
// A rendered version, out/vN/: complete and never changed. file: NN.png in its order.
export type CarouselVersionSlide = {id: string; title: string; text: string; file: string; url: string; source: string | null};
export type CarouselVersion = {name: string; created: number; width: number; height: number; note: string; slides: CarouselVersionSlide[]};
export type CarouselDetail = Omit<ReelSummary, 'words'> & {
  kind: 'carousel';
  width: number;
  height: number;
  slides: CarouselSlide[];
  versions: CarouselVersion[]; // newest first
  credits: string;
  caption: string;
  automation: string;
  from: {slug: string; title: string | null} | null; // the video whose script it started from (from.txt)
  rendering: boolean; // ./render.sh running from the studio
  renderError: string | null; // why the last one from the studio failed (its log's last lines), until the next one starts
  installing: boolean; // npm install still running
};

export type SkillCategory = 'general' | 'style' | 'format';
export type SkillSummary = {id: string; name: string; description: string; category: SkillCategory; path: string; fileCount: number};
export type SkillFile = {path: string; size: number};
export type SkillDetail = SkillSummary & {entry: string; files: SkillFile[]};
export type SkillDocument = {path: string; content: string | null; note?: string};
export type FootageClip = {name: string; url: string; size: number; mtime: number};

/* ───── Visual styles (styles/<id>/style.json at the repo root) ───── */

export type StyleColor = {name: string; hex: string; meaning: string};
export type StyleFont = {family: string; css: string; weight?: number; google?: string; use: string; sample: string}; // google: the family as Google Fonts' css2 wants it
// A style as a video names it. ready: it has its own skill and template.
// ready: the style has its own skill and template. template: the folder new videos copy (its own, or the default style's).
// How a video's thumbnail (its cover) looks in this style: style.json "thumbnail".
export type StyleThumbnail = {look: string[]; avoid: string[]; example: string | null}; // example: url of a sample
// How the style looks as an Instagram carousel (4:5 slides): style.json "carousel". A style without it isn't offered for
// carousels. examples: urls of sample slides.
export type StyleCarousel = {look: string[]; avoid: string[]; examples: string[]};
export type StyleRef = {id: string; name: string; ready: boolean; skill: string | null; template: string};
export type Style = {
  id: string;
  name: string;
  summary: string;
  default: boolean; // the workspace's default (style.json "default": true)
  projectDefault: boolean; // the open project's default (Ajustes → Perfil, its profile.json "style"); wins over default
  skill: string | null; // the skill that makes videos in this style (repo-relative)
  template: string | null; // the folder new videos are copied from
  cutouts: boolean; // makes photo cutouts (needs the Python venv with rembg)
  palette: StyleColor[];
  fonts: StyleFont[];
  look: string[];
  motion: string[];
  sources: string[]; // where its pictures come from
  avoid: string[];
  thumbnail: StyleThumbnail | null;
  carousel: StyleCarousel | null;
  examples: string[]; // urls of approved frames
  references: string[]; // urls of the inspiration it came from
};

/* ───── Formats: the kind of video (formats/<id>/format.json at the repo root) ───── */

// How a video is made, apart from how it looks (that's its style): all animation over a generated voice, or the
// creator talking to camera with animations over his recording, … footage: it needs his recording (uploaded to
// footage/); voiceOnly: of that recording only his voice is used (audio, or a video whose picture is dropped).
export type ReelFormatRef = {id: string; name: string; footage: boolean; voiceOnly: boolean; skill: string | null};
export type ReelFormat = {
  id: string;
  name: string;
  summary: string;
  default: boolean; // the workspace's default (format.json "default": true)
  skill: string | null; // the skill that makes videos in this format (repo-relative)
  overlay: string | null; // files it adds over the style's template when a video is created
  footage: boolean;
  voiceOnly: boolean;
  how: string[]; // how a video in this format gets made
  screen: string[]; // what's on screen
  editing: string[]; // how it's cut
  avoid: string[];
  examples: string[]; // urls of frames of videos made in it
  references: string[]; // urls of the references it came from
};

/* ───── Ideas de contenido (projects/<id>/ideas.json) ───── */

export const IDEA_COLORS = ['blue', 'green', 'amber', 'pink', 'violet', 'teal', 'orange', 'red', 'gray'] as const;
export type IdeaColor = (typeof IDEA_COLORS)[number];
// The icons a vertical can have (lucide's names; the page maps each one to its component). The first is the default.
export const IDEA_ICONS = [
  'lightbulb', 'wallet', 'piggy-bank', 'trending-up', 'landmark', 'briefcase', 'rocket', 'code', 'cpu',
  'bot', 'shield', 'globe', 'graduation-cap', 'book-open', 'brain', 'flask-conical', 'heart', 'heart-pulse',
  'dumbbell', 'utensils', 'plane', 'house', 'leaf', 'camera', 'clapperboard', 'mic', 'music', 'gamepad-2',
  'palette', 'pen-tool', 'megaphone', 'users', 'message-circle', 'newspaper', 'scale', 'sparkles', 'flame',
  'star', 'target', 'trophy',
] as const;
export type IdeaIcon = (typeof IDEA_ICONS)[number];
// A content vertical: a line of content the channel works on. Its description says what belongs in it.
export type IdeaVertical = {id: string; name: string; description: string; color: IdeaColor; icon: IdeaIcon};
export type Idea = {
  id: string;
  title: string;
  notes: string;
  vertical: string | null; // id of its IdeaVertical, if it has one
  created: number;
  updated: number;
};
export type IdeaList = {id: string; name: string; cards: Idea[]}; // cards in their order
export type IdeasBoard = {verticals: IdeaVertical[]; lists: IdeaList[]};

/* ───── Perfil de audiencia (projects/<id>/config/audience.json; the "who" is the profile's audience) ───── */

export type AudienceWant = {want: string; so1: string; so2: string}; // What they want → So I can… → So I can…
export type AudienceLevels = {problem: string; unaware: string; problemAware: string; solutionAware: string; productAware: string};
export type Audience = {
  who: string;
  result: string;
  product: {what: string; price: string; problems: string}; // what empty: no product
  wants: AudienceWant[];
  problems: string[]; // named problems, most important first
  levels: AudienceLevels[]; // one row per top problem
  onboarded: boolean;
};
// Reel page → Alineación con tu audiencia: the script judged against the Perfil de audiencia (videos/<slug>/audience-check.json).
export type ScriptCheckLevel = 'unaware' | 'problemAware' | 'solutionAware' | 'productAware' | '';
export type ScriptCheckCriterion = {key: string; label: string; score: number; max: number; note: string};
export type ScriptCheck = {
  score: number; // 0–100, the sum of the criteria
  verdict: string;
  problem: string; // the profile's problem or want it speaks to, '' if none
  level: ScriptCheckLevel; // the awareness level it talks to
  criteria: ScriptCheckCriterion[];
  good: string[];
  fixes: {line: string; why: string; try: string}[];
  script: string; // hash of the script it judged
  at: number;
  model?: string; // who judged it: the agent and its model ("Claude Code · claude-sonnet-…"); older checks don't say
};
export type ScriptCheckState = {audience: boolean; script: boolean; running: boolean; stale: boolean; check: ScriptCheck | null; error: string};
// Reel page → Fuerza del gancho: the script's opening judged on a fixed rubric (videos/<slug>/hook-check.json).
export type HookCheck = {
  score: number; // 0–100, the sum of the criteria
  verdict: string;
  hook: string; // the opening it judged as the hook, quoted from the script
  question: string; // the question it leaves the viewer with, '' if none
  criteria: ScriptCheckCriterion[];
  good: string[];
  fixes: {line: string; why: string; try: string}[];
  alternatives: {hook: string; second: string}[]; // other openings, each with its second sentence
  script: string; // hash of the script it judged
  at: number;
  model?: string;
};
// The model each script review runs on, per project and agent (its badge on the reel page). chosen: '' = the default.
export type CheckModels = {agent: string; options: {id: string; label: string}[]; chosen: Record<'audience' | 'hook', string>};
export type HookCheckState = {script: boolean; running: boolean; stale: boolean; check: HookCheck | null; error: string};
export type WantOption = {so1: string; so2: string};
export type Pillar = {name: string; icon: IdeaIcon; wants: string[]; posts: string[]; narrow: string};
export type PillarSet = {name: string; pillars: Pillar[]; leftovers: string[]};

/* ───── Where Cristian is in the UI (sent with every message to the agent) ───── */

export type UiContext = {
  page: 'account' | 'library' | 'scheduled' | 'ideas' | 'audience' | 'automations' | 'audit' | 'sources' | 'inspiration' | 'research' | 'styles' | 'formats' | 'settings' | 'new' | 'newCarousel' | 'reel' | 'carousel';
  slug?: string;
  style?: string; // style open on the Estilos page (styles/<id>)
  videoFormat?: string; // format open on the Formatos page (formats/<id>)
  version?: string; // out/<version>.mp4 in the player
  live?: boolean; // live preview of the code instead of a render
  t?: number; // player time, seconds
  act?: string;
  playing?: boolean;
  tab?: string; // assets tab open (Recortes, Boards…)
  scriptDirty?: boolean;
  inspiration?: string; // account (and reel) open on the Inspiración page: "@user" or "@user/CODE"
  sourceItem?: string; // result open on the Fuentes de información page (its id)
  research?: string; // research open on the Investigación page: "<id>" or "<id>/<video key>"
  slide?: string; // carousel: id of the slide shown big
  slideN?: number; // carousel: its position (1-based) in what's shown
};

/* ───── Chat ───── */

// A note for the agent, sent with the next message. Videos: an instant of the player (t, act, said). Carousels: a slide
// (slide.id, stable across reorders; n: its position when commented; version: the out/vN it was looking at, null for
// the draft), with t 0.
export type CommentSlide = {id: string; n: number; title?: string; version: string | null; draft?: boolean}; // draft: seen in the draft (its picture from version)
export type Comment = {id: string; t: number; act?: string; said?: string; version?: string; live?: boolean; text: string; frame?: string; slide?: CommentSlide};
export type ChatItem =
  | {id: string; role: 'user'; text: string; comments: Comment[]; refs?: InspirationRef[]; ideas?: IdeaRef[]; images?: string[]; ts: number} // images: pasted ones, at /chat-images/<name>
  | {id: string; role: 'assistant'; text: string; ts: number}
  | {id: string; role: 'tool'; name: string; summary?: string; result?: string; isError?: boolean; done?: boolean; ts: number}
  | {id: string; role: 'permission'; name: string; summary?: string; detail?: string; state: 'pending' | 'allowed' | 'denied' | 'expired'; ts: number} // the agent asking before it acts
  | {id: string; role: 'status'; text: string; error?: boolean; ts: number};
export type ChatState = {
  id: string;
  sessionId: string | null;
  resume: string | null; // command that continues this conversation in a terminal
  items: ChatItem[];
  running: boolean;
  started: number | null;
  live: string;
  tool: string | null;
  model: string; // '' = the CLI's default
  effort: string; // '' = the model's default
  mode: string; // how it asks for permission; '' if this agent has no choice
  context: ChatContext | null; // how full the session's context window is, as of its last reply
  // On the web (the account's docs/motor-central.md §10, chat): a turn is a job for the motor. queued: what its turn
  // says while it waits there ("2 antes que tú en la cola"); cost: the credits its last turn is expected to use, then
  // what it used (null while unknown, or when it isn't charged).
  queued?: string | null;
  cost?: ChatCost | null;
};
export type ChatCost = {estimate: number | null; credits: number | null};
// A turn as the motor reports it while it runs (its job's progress) and when it's over: the conversation's key (a
// video's, once a general one moved to it), what it has said so far and the items of this turn, as in its file.
export type ChatTurnReport = {key: string; chat: string; started: number | null; live: string; tool: string | null; items: ChatItem[]; context: ChatContext | null; moved?: string; omitted?: number};

// The model and reasoning effort a conversation runs with, chosen in the chat's message box.
export type AgentModel = {id: string; label: string; efforts: string[]; defaultEffort: string | null; contextWindow: number | null};
// How a conversation asks for permission (the first is the default). Chosen in its message box.
export type PermissionMode = {id: string; label: string; description: string};
// A slash command for the message box: the CLI's own (its skills and built-ins) or the studio's (studio: true).
export type ChatCommand = {name: string; description: string; args?: string; studio?: boolean};
// What the message box offers with the agent in use.
// choice: what a new conversation starts on (the last one chosen in this project, else the CLI's defaults).
export type ChatOptions = {agent: string; models: AgentModel[]; modes: PermissionMode[]; commands: ChatCommand[]; choice: {model: string; effort: string}};
// used: tokens in the context after the last reply (null: unknown, e.g. just compacted); window: the model's size.
export type ChatContext = {used: number | null; window: number | null};

// A key's conversations (a reel's, or the general one), shown as tabs; closed ones stay in the history.
// agent: the CLI whose session it is (null: none yet, so it'll be the one in use).
export type ChatMeta = {id: string; title: string | null; created: number; lastTs: number | null; running: boolean; unread: boolean; closed: boolean; agent: string | null};
export type ChatList = {active: string; chats: ChatMeta[]};

/* ───── Agents (sidebar) ───── */

export type AgentState = 'working' | 'needs' | 'review' | 'error' | 'idle' | 'new';
export type AgentInfo = {
  key: string;
  state: AgentState;
  started: number | null;
  tool: string | null;
  snippet: string;
  lastTs: number | null;
  error: string | null;
  agent: string | null; // the CLI of the conversation this state is from (null: none yet, so the one in use)
};
export type Agent = AgentInfo & {
  slug: string | null; // null = the general conversation (library)
  title: string | null;
  kind: PublicationKind | null; // what its publication is (null for the general conversation)
};

/* ───── Image sources (config/images.json, set in Ajustes → Extracción de datos) ───── */

// Image tools, without a mandatory order. Entries without keys are always available;
// settings only toggle API integrations. Each tool lives in tools/ at the repo root.
export const IMAGE_SOURCES = [
  {id: 'commons', label: 'Wikimedia Commons', key: null, tool: 'commons.py', license: 'CC0, dominio público o CC BY / BY-SA (estas piden autor y licencia en los créditos)'},
  {id: 'openverse', label: 'Openverse', key: null, tool: 'openverse.py', license: 'CC0, dominio público o CC BY / BY-SA de Flickr, NASA, museos y más (las CC BY piden autor y licencia en los créditos)'},
  {id: 'pexels', label: 'Pexels', key: 'PEXELS_API_KEY', tool: 'pexels.py', license: 'Licencia Pexels: uso libre, crédito opcional'},
  {id: 'pixabay', label: 'Pixabay', key: 'PIXABAY_API_KEY', tool: 'pixabay.py', license: 'Licencia Pixabay: uso libre, crédito opcional; fotos, ilustraciones y vectores'},
  {id: 'unsplash', label: 'Unsplash', key: 'UNSPLASH_ACCESS_KEY', tool: 'unsplash.py', license: 'Licencia Unsplash: uso libre, con crédito al fotógrafo y a Unsplash'},
  {id: 'generated', label: 'Imágenes generadas (OpenAI)', key: 'OPENAI_API_KEY', tool: 'generate_image.py', license: 'Generadas con IA: se anotan como tales en los créditos'},
] as const;
export type ImageSourceId = (typeof IMAGE_SOURCES)[number]['id'];
export type ImageSources = Record<ImageSourceId, boolean>; // keyless tools always true; API integrations also need their key

/* ───── Social-media scraper (config/social.json, set in Ajustes → Extracción de datos) ───── */

// Where Inspiración downloads Instagram reels from: one at a time, each with its own key.
export const SOCIAL_SOURCES = [
  {id: 'apify', label: 'Apify', key: 'APIFY_TOKEN', pricing: 'Cobra por reel de tu saldo. El plan gratuito trae 5 US$ al mes; para gastar más hace falta un plan mensual.'},
  {
    id: 'scrapecreators',
    label: 'ScrapeCreators',
    key: 'SCRAPECREATORS_API_KEY',
    pricing: 'Créditos de prepago que no caducan, sin mensualidad: 25 000 por 47 US$ y 100 gratis al registrarte. Gasta 1 crédito por petición.',
  },
] as const;
export type SocialSourceId = (typeof SOCIAL_SOURCES)[number]['id'];

/* ───── Requirements (Ajustes → Requisitos) ───── */

// A program or download the studio relies on. neededBy: null when every video needs it, else what uses it
// (styles, or Inspiración); empty: nothing in the workspace uses it now, and unused says what would.
// fix: how to install or repair it; auto when the studio can run it itself (button), otherwise a command to copy.
export type Requirement = {
  id: string;
  label: string;
  ok: boolean;
  version: string | null;
  detail: string;
  neededBy: string[] | null;
  unused?: string;
  fix: {label: string; command: string; auto: boolean} | null;
  job: {running: boolean; ok: boolean | null; log: string; started: number} | null;
};

/* ───── Settings ───── */

export type KeyStatus = {
  name: string;
  label: string;
  set: boolean;
  last4: string | null;
  check: {ok: boolean; info: string; at: number} | null;
};
export type Settings = {mode: 'local' | 'account'; keys: KeyStatus[]};

// The coding-agent CLI the studio drives: the one installed on this machine, with its own login.
export type AgentCliStatus = {
  id: string; // 'claude' | 'codex'
  label: string; // 'Claude Code' | 'Codex'
  installed: boolean;
  path: string | null;
  version: string | null;
  loggedIn: boolean;
  account: string | null; // e.g. "tú@correo · Org · team"
  error: string | null;
  checkedAt: number;
};

// Ajustes → Agente: every CLI the studio knows, and the one it uses (current).
export type AgentChoice = {current: string; agents: AgentCliStatus[]};
// What's left of a plan: one window per limit (the session's, the week's). resetsAt in ms; null when it isn't known.
// asOf: when a CLI that can't be asked last said it (Codex, in its session logs); null: it's the current figure.
// note: why there are no windows.
export type AgentUsageWindow = {label: string; percent: number; resetsAt: number | null};
export type AgentUsage = {windows: AgentUsageWindow[]; asOf: number | null; note: string | null};

/* ───── Websocket events ───── */

export type ChatEvent =
  | {op: 'append' | 'patch'; item: ChatItem}
  | {op: 'delta'; text: string}
  | {op: 'tool'; tool: string}
  | {op: 'state'; running: boolean; started?: number}
  | {op: 'session'; sessionId: string; resume: string}
  | {op: 'context'; context: ChatContext}
  | {op: 'options'; model: string; effort: string}
  | {op: 'mode'; mode: string}
  | {op: 'moved'; to: string} // a general conversation went on in the video it created
  | {op: 'reload'} // read it again (the web: its turn moved on the motor; chat '' is any of the key's)
  | {op: 'chats'};

// workspace: the studio now works on another folder (every page reloads).
export type ServerEvent = {type: 'changed'; slug: string} | {type: 'workspace'} | {type: 'inspiration'} | {type: 'account'} | {type: 'projects'} | {type: 'ideas'} | {type: 'sources'} | {type: 'research'} | {type: 'automations'} | {type: 'audit'} | {type: 'styles'} | {type: 'formats'} | {type: 'audience'} | {type: 'cloud'} | {type: 'sync'; project: string; state: SyncActivity; done: number; total: number} | {type: 'synced'; project: string; paths: string[]} | ({type: 'chat'; slug: string; chat: string} & ChatEvent);

/* ───── Profile and voice (config/, set in Ajustes) ───── */

// Who makes the videos and for whom. The agent's prompts follow it over the skills' defaults.
export type Profile = {
  name: string;
  language: string; // of the videos and of the conversation with the agent
  platform: string;
  audience: string;
  duration: number; // target length in seconds
  caption: string; // rules for the post's caption
  notes: string; // anything else the agent should always keep in mind
  format: Format; // of new videos; set from the platform's preset, can be changed by hand
  style: string | null; // the style new videos start in (styles/<id>); null: the workspace's default
};

// Size, frame rate and loudness target of a video. Each video keeps its own in src/format.json, copied
// from the profile when it's created (the template's Root.tsx, lib.ts, render.sh, snap.sh and mix.py read it).
export type Format = {width: number; height: number; fps: number; lufs: number};
export const FPS_OPTIONS = [24, 25, 30, 50, 60] as const;
const VERTICAL: Format = {width: 1080, height: 1920, fps: 30, lufs: -14};
// What each platform asks for. Unknown platforms get the first one.
export const PLATFORM_FORMATS: Record<string, Format> = {
  'Instagram Reels': VERTICAL,
  TikTok: VERTICAL,
  'YouTube Shorts': VERTICAL,
  LinkedIn: VERTICAL,
};
export const platformFormat = (platform: string): Format => PLATFORM_FORMATS[platform] ?? VERTICAL;

// The narration voice (ElevenLabs). wordsPerSec is measured from a sample with these settings.
export type Voice = {
  enabled: boolean; // off: no narration is generated (the agent works with stand-in timings)
  voiceId: string | null;
  voiceName: string | null;
  model: string;
  speed: number;
  stability: number;
  similarity: number;
  style: number;
  speakerBoost: boolean;
  wordsPerSec: number;
};
export type VoiceRef = {id: string; name: string; own: boolean}; // own: the video has its own voice
// A voice of the ElevenLabs account, to choose from.
export type VoiceOption = {id: string; name: string; category: string; description: string | null; previewUrl: string | null; labels: string[]};
export type VoiceModel = {id: string; name: string; description: string | null; languages: string[]};
export type VoiceSample = {audio: string; seconds: number; words: number; wordsPerSec: number}; // audio: data: URL

/* ───── Inspiración (inspiration/ in the workspace) ───── */

// What the agent says about one reel (analysis.json). Text in the creator's language.
export type ReelAnalysis = {
  topic: string;
  hook: {text: string; visual: string; why: string}; // the first 3 s
  structure: {tag: BeatTag; start: number; end: number; summary: string}[];
  visuals: string[]; // visual devices (text on screen, b-roll, face to camera…)
  cta: string | null;
  takeaways: string[]; // what's worth borrowing
  at: number;
};
export type ReelTranscript = {language: string | null; duration: number | null; text: string; segments: {start: number; end: number; text: string}[]; words: number; wps: number | null; noAudio?: boolean};

// A reel of another account, downloaded with Apify. views: plays shown on Instagram (or views when absent).
// ratio: views over the median of the account's downloaded reels (null for accounts with fewer than 5).
export type InspirationReel = {
  account: string;
  code: string;
  url: string;
  caption: string;
  posted: string | null; // ISO date
  views: number | null;
  likes: number | null;
  comments: number | null;
  duration: number | null;
  music: string | null;
  ratio: number | null;
  files: {thumb: boolean; hook: boolean; sheets: string[]};
  transcript: ReelTranscript | null;
  analysis: ReelAnalysis | null;
  // pending: waiting to be processed · processed: transcribed, waiting for "Analizar video" (loose videos are
  // never analysed on their own) · error: the last processing or analysis failed
  state: 'pending' | 'processing' | 'processed' | 'analyzing' | 'ready' | 'error';
  error: string | null;
  added: number;
  metricsAt: number; // when views, likes, comments and meta were read from Instagram ("Actualizar métricas")
  refreshing: boolean; // reading them again now
  // The metadata saved with them (meta.json, all Apify returned), the fields worth listing: text, numbers,
  // yes/no, lists of text; objects flattened one level ("musicInfo.song_name").
  meta: Record<string, string | number | boolean | string[]> | null;
};

// A row of the reels table (from the index, server/inspiration-index.ts): what the table shows; the card asks
// for the whole reel (InspirationReel).
export type InspirationRow = {
  account: string;
  code: string;
  url: string;
  title: string; // the agent's topic, else the caption's first line, else the code
  hook: string | null; // what's said and read in the first 3 s
  posted: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  duration: number | null;
  ratio: number | null;
  wps: number | null;
  state: InspirationReel['state'];
  error: string | null;
  thumb: boolean;
  metricsAt: number;
};
export type InspirationList = {rows: InspirationRow[]; total: number; counts: Partial<Record<InspirationReel['state'], number>>; accounts: string[]};

// What's running for an account (in memory; reels left half-way show as pending after a restart).
export type InspirationJob = {stage: 'fetching' | 'processing' | 'analyzing' | 'summary'; done: number; total: number; started: number};

// From Apify's profile scraper, when the account is scanned or updated.
export type InspirationProfile = {followers: number | null; following: number | null; posts: number | null; bio: string | null; verified: boolean; category: string | null; website: string | null; at: number};

export type InspirationAccount = {
  username: string;
  fullName: string | null;
  profile: InspirationProfile | null;
  avatar: boolean; // avatar.jpg, its profile picture
  followed: boolean; // added as an account (false: only loose reels of it were added)
  added: number;
  fetched: number | null;
  reels: number;
  median: number | null;
  analysis: {text: string; at: number; reels: number; codes?: string[]} | null; // the account as a whole (markdown); codes: the reels it read, most viewed first (absent in older ones)
  job: InspirationJob | null;
  error: string | null; // the last fetch or job failure
};

export type InspirationStatus = {
  accounts: InspirationAccount[];
  scraper: {id: SocialSourceId; label: string; ready: boolean}; // the source in use; ready: its key is set
  transcriber: boolean; // faster-whisper and its model ready (Ajustes → Requisitos)
  loose: {job: InspirationJob | null; error: string | null}; // downloading loose reels (owners not known yet)
};

/* ───── Investigación: what's working on a topic in TikTok, YouTube Shorts and Instagram (projects/<id>/research/) ───── */

export const RESEARCH_PLATFORMS = [
  {id: 'tiktok', label: 'TikTok', via: 'ScrapeCreators', key: 'SCRAPECREATORS_API_KEY'},
  {id: 'youtube', label: 'YouTube Shorts', via: 'ScrapeCreators', key: 'SCRAPECREATORS_API_KEY'},
  {id: 'instagram', label: 'Instagram', via: 'Apify', key: 'APIFY_TOKEN'},
] as const;
export type ResearchPlatform = (typeof RESEARCH_PLATFORMS)[number]['id'];
// How far back a search looks (days; 0: any time).
export const RESEARCH_SINCE = [7, 30, 90, 180, 365, 0] as const;
export const RESEARCH_MAX_ANALYSE = 12; // the most videos one "Analizar" takes
// The tasks the agent does in a research, each on the model and effort chosen in Investigación → Configuración
// (projects/<id>/config/research.json; '' for either: the default).
export const RESEARCH_TASKS = ['queries', 'relevance', 'analysis', 'report'] as const;
export type ResearchTask = (typeof RESEARCH_TASKS)[number];
export type ResearchSettings = Record<ResearchTask, {model: string; effort: string}>;
// defaults: what '' runs each task on, as a label (Haiku for the quick ones, Sonnet for the analyses, with Claude).
export type ResearchSettingsView = {agent: string; settings: ResearchSettings; models: {id: string; label: string; efforts: string[]}[]; defaults: Record<ResearchTask, string>};

export type ResearchOptions = {
  platforms: ResearchPlatform[];
  sinceDays: number; // one of RESEARCH_SINCE
  maxSeconds: number; // longer videos aren't kept (lives, long videos)
  country: string | null; // ISO code the searches are made from (TikTok's and YouTube's region), from the audience
  perQuery: number; // Instagram: reels per search (Apify charges per reel)
};

// A video found, in the same shape for the three platforms. followers: its author's, when the platform says it
// (TikTok; null otherwise). saves: TikTok's "favoritos". relevant: the agent's read of whether it's for this
// audience (null until it reads it), with its reason.
export type ResearchVideo = {
  key: string; // "<platform>-<id>", its folder
  platform: ResearchPlatform;
  id: string;
  url: string;
  author: string; // handle, without @
  authorName: string | null;
  followers: number | null;
  title: string; // caption or title
  posted: string | null; // ISO date
  duration: number | null; // seconds
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  region: string | null; // the country the platform gives (TikTok)
  queries: string[]; // the searches that found it
  relevant: boolean | null;
  reason: string | null;
  // Derived (server/research.ts score): views over followers, views per day since posted, interactions over views
  // (likes + comments + shares + saves), and 0–100: how it ranks in its research on those.
  ratio: number | null;
  perDay: number | null;
  engagement: number | null;
  score: number | null;
  thumb: boolean;
  // Analysis, as in Inspiración: pending · processing (download, frames, transcript) · processed · analyzing · ready · error
  state: 'pending' | 'processing' | 'processed' | 'analyzing' | 'ready' | 'error';
  error: string | null;
  analysis: ReelAnalysis | null;
};
export type ResearchVideoDetail = ResearchVideo & {transcript: ReelTranscript | null; files: {thumb: boolean; hook: boolean; sheets: string[]}};

// What's running in a research (in memory).
export type ResearchJob = {stage: 'queries' | 'searching' | 'filtering' | 'processing' | 'analyzing' | 'report'; done: number; total: number; started: number; note?: string};

// Per platform, how the last search went: found (after dedupe and filters), the cost, and its problem if any.
export type ResearchRun = {platform: ResearchPlatform; found: number; cost: string; error: string | null};

export type Research = {
  id: string; // 8 hex, its folder
  topic: string;
  queries: string[];
  options: ResearchOptions;
  created: number;
  searched: number | null;
  runs: ResearchRun[];
  report: {text: string; at: number; keys: string[]} | null; // markdown; keys: the videos it read
  error: string | null;
  job: ResearchJob | null;
  counts: {videos: number; relevant: number; analysed: number};
};
export type ResearchDetail = Research & {videos: ResearchVideo[]};
export type ResearchStatus = {
  researches: Research[];
  ready: Record<ResearchPlatform, boolean>; // its key is set
  transcriber: boolean;
  youtubeDownloader: boolean; // yt-dlp in the venv (Ajustes → Requisitos → Transcripción)
};
// What a search would cost at most, before launching it.
export type ResearchEstimate = {lines: {platform: ResearchPlatform; text: string}[]; usd: number};

// A reel attached to a message of the general conversation: one of Inspiración's ("Usar como referencia"), or, own,
// one of his account's (Mi cuenta → "Preguntar sobre este reel").
export type InspirationRef = {account: string; code: string; label: string; own?: boolean};
// An idea from Ideas de contenido attached to a message: the server reads the rest from the board.
export type IdeaRef = {id: string; title: string};

/* ───── Mi cuenta: the creator's own Instagram account (config/account.json; its reels in account/<user>/) ───── */

export type OwnReel = {
  code: string;
  url: string;
  caption: string;
  posted: string | null;
  views: number | null;
  likes: number | null; // null when hidden
  comments: number | null;
  duration: number | null;
  music: string | null;
  thumb: boolean; // thumb.jpg, its cover
  ratio: number | null; // views ÷ the median of the loaded reels (needs 5)
  engagement: number | null; // (likes + comments) ÷ views
  metricsAt: number;
  video: {slug: string; title: string | null} | null; // the project's video it was made from (matched by its text)
  // Its analysis, started by hand ("Analizar"): like Inspiración's (the video is transcribed, its frames taken,
  // then the agent analyses it), plus queued: waiting for its turn.
  state: 'pending' | 'queued' | 'processing' | 'processed' | 'analyzing' | 'ready' | 'error';
  error: string | null;
  topic: string | null; // the agent's, once analysed
  hook: string | null; // what's said and read in the first 3 s (the agent's)
  wps: number | null; // words per second of the voice, once transcribed
  // From Instagram itself, through his Reel Studio account (Ajustes → Instagram); null without it or while Meta
  // has nothing yet (up to 48 h after posting).
  saves: number | null;
  shares: number | null;
  reach: number | null; // accounts that saw it (Meta's estimate)
  avgWatch: number | null; // seconds watched per play, on average
  retention: number | null; // avgWatch ÷ duration
  skipRate: number | null; // % of plays skipped in the first seconds
};

// A reel's card in Mi cuenta: the reel, its place by views (0: no views), its saved metadata (flattened like
// Inspiración's), and once processed its transcript, frames and the agent's analysis.
export type OwnReelCard = {
  reel: OwnReel;
  rank: number;
  meta: Record<string, string | number | boolean | string[]> | null;
  transcript: ReelTranscript | null;
  analysis: ReelAnalysis | null;
  files: {hook: boolean; sheets: string[]};
};

// A video's reel on Instagram (Mi cuenta), for the library.
export type PostedReel = {code: string; url: string; views: number | null; ratio: number | null; posted: string | null};

// Mi cuenta's table: one page of the reels (the studio's index), filtered and in order.
export type OwnReelList = {rows: OwnReel[]; total: number};

export type AccountStatus = {
  username: string | null; // null: not set up yet
  fullName: string | null;
  profile: InspirationProfile | null;
  avatar: boolean;
  fetched: number | null; // last download
  count: number; // reels downloaded
  top: OwnReel[]; // the most viewed
  median: number | null;
  engagement: number | null; // mean of the reels' (likes + comments) ÷ views
  job: {limit: number; started: number} | null; // downloading now
  error: string | null; // of the last download
  states: Partial<Record<OwnReel['state'], number>>; // reels by their analysis's state
  analysis: {done: number; total: number; started: number} | null; // reels being analysed now (Analizar), in memory
  transcriber: boolean; // faster-whisper ready (Ajustes → Requisitos): analysing needs it
  scraper: {id: SocialSourceId; label: string; ready: boolean};
  // Instagram's own numbers (saves, shares…), read with each download when the project has an account in
  // Ajustes → Instagram: which one, when they were last read and what went wrong then.
  insights: {account: string | null; at: number | null; error: string | null};
};

/* ───── Reel Studio's account (server/cloud.ts, the ai-reel-gen-cloud site) ───── */

// insights: false → it was connected before the metrics permission: connect it again in the panel.
// tokenExpiresAt null: the token doesn't expire. renews false: reconnect it in the panel before tokenExpiresAt.
export type CloudAccount = {id: number; username: string; name: string | null; pictureUrl: string | null; tokenExpiresAt: string | null; renews?: boolean; insights: boolean};
// account: the one this project uses (the account's choice when it's registered; else picked, or the one with Mi
// cuenta's handle). disconnected: the @ its account chose but that isn't connected now. projectGone: the account no
// longer has this project.
export type CloudStatus = {
  url: string;
  email: string | null;
  signedIn: boolean;
  user: {id: number; email: string; name: string | null} | null;
  metaApp: boolean;
  accounts: CloudAccount[];
  panelUrl: string;
  account: CloudAccount | null;
  disconnected: string | null;
  projectGone: boolean;
  error: string | null;
};
// The indicator's view of it, known without the network. online: null until a signed-in call has tried.
export type CloudSession = {signedIn: boolean; email: string | null; url: string; online: boolean | null; checkedAt: number | null};
// A project as the account has it. instagramSetAt null: nobody chose; set with instagram null: "Ninguna".
export type CloudProjectView = {
  id: string;
  slug: string;
  name: string;
  localCreated: number | null;
  instagram: {accountId: number | null; username: string; connected: boolean} | null;
  instagramSetAt: string | null;
  createdAt: string;
  updatedAt: string;
  sync: SyncRemoteState | null;
  origin?: 'app' | 'web'; // where it was created: a computer, or the web (the motor brings those by itself)
};
export type CloudProjectState = 'none' | 'pending' | 'linked' | 'other-account' | 'local-only' | 'deleted';
export type LocalCloudProject = {id: string; name: string; created: number; cloudId: string | null; state: CloudProjectState};
export type CloudProjectMatch = {local: string; cloud: CloudProjectView};
export type CloudProjects = {signedIn: boolean; local: LocalCloudProject[]; remoteOnly: CloudProjectView[]; matches: CloudProjectMatch[]; error: string | null};
// A service key here and in the account. Never its value: the last characters, and whether the two copies match.
export type CloudKeyState = 'none' | 'local' | 'cloud' | 'same' | 'different';
export type CloudKey = {name: string; label: string; state: CloudKeyState; localLast4: string | null; cloudLast4: string | null; updatedAt: string | null; updatedBy: string | null; unreadable: boolean};
// error: the account couldn't be asked, so state only says what's on this computer.
export type CloudKeys = {signedIn: boolean; keys: CloudKey[]; error: string | null};
export type CloudKeysMoved = CloudKeys & {moved: string[]; failed: {name: string; label: string; error: string}[]};
export type CloudReelMetrics = {views: number | null; reach: number | null; saves: number | null; shares: number | null; likes: number | null; comments: number | null; interactions: number | null; avgWatchMs: number | null; totalWatchMs: number | null; skipRate: number | null; reposts: number | null};
export type CloudReelInsights = {code: string | null; mediaId: string; permalink: string | null; postedAt: string | null; metrics: CloudReelMetrics; error: string | null};

/* ───── Projects: one per channel, in projects/<id>/ (server/workspace.ts) ───── */

// avatar: when its picture (projects/<id>/avatar.*) last changed, for the image's URL; null: none (its initial shows).
// shared: on the account's web, someone else's project that was shared with this user to see (owner: their name or
// email); never set by the app's own server.
export type Project = {id: string; name: string; created: number; videos: number; current: boolean; avatar: number | null; cloud: {id: string; active: boolean} | null; shared?: {owner: string}};
// What deleting a project would take with it. account: its Instagram handle; reels: those downloaded in Mi cuenta.
export type ProjectContents = {videos: number; ideas: number; verticals: number; account: string | null; reels: number; inspiration: number; conversations: number};

/* ───── Automatizaciones (projects/<id>/automations.json) ───── */

// What a step does; other kinds of action join this union. account: downloads the newest reels of Mi cuenta and its
// profile. post: reads one of Mi cuenta's reels again (label: its caption when it was chosen, to tell which one it is).
export const MAX_ACCOUNT_REELS = 200;
export const MAX_ANALYSIS_SECONDS = 180; // the longest reel an account's "Analizar…" takes
// agent step: agent/model/effort pin the CLI it runs on (absent: the one in Ajustes, with its starting choice).
// sources: an agent extracts what's new from Fuentes de información (those ids; none: every active one), on its CLI like an agent step.
export type AutomationStep = {type: 'agent'; prompt: string; agent?: string; model?: string; effort?: string} | {type: 'sources'; sources: string[]; agent?: string; model?: string; effort?: string} | {type: 'account'; limit: number} | {type: 'post'; code: string; label: string} | {type: 'external'; username: string; limit: number}; // username ALL_EXTERNAL: every scanned account of the project when it runs
export const ALL_EXTERNAL = '*';
// tz: the time zone its cron is in (IANA), the one of whoever saved it last; absent: the computer that runs it (one saved
// before there were zones).
export type Automation = {id: string; name: string; cron: string; tz?: string; enabled: boolean; steps: AutomationStep[]; created: number};
export type AutomationInput = Pick<Automation, 'name' | 'cron' | 'tz' | 'enabled' | 'steps'>;
// interrupted: the studio closed while it was running.
export type AutomationRunState = 'running' | 'done' | 'error' | 'stopped' | 'interrupted';
// A step as it was when the run started. chat: its conversation (an agent's, once started). summary: what it ended up saying or doing.
// video: the video its conversation moved to (it made one); absent: it's in the general conversation. videos: the ones it created.
export type AutomationRunStep = AutomationStep & {state: AutomationRunState | 'pending'; chat: string | null; video?: string; videos?: string[]; summary?: string};
// stopping: asked to stop while a step that can't be cut short finishes.
export type AutomationRun = {id: string; automation: string; name: string; trigger: 'cron' | 'manual'; started: number; ended: number | null; state: AutomationRunState; stopping?: boolean; error?: string; steps: AutomationRunStep[]};
// runs: most recent first.
// Automatizaciones → a step's agent: each CLI that can run one, with its models and what a new conversation starts on.
export type AutomationAgent = {id: string; label: string; ready: boolean; default: boolean; models: AgentModel[]; choice: {model: string; effort: string}};
// Memoria: what an automation's agents keep from one run to the next (projects/<id>/automation-memory/<automation>.json,
// written only by the studio: server/automation-memory.ts). One entry per thing:
// note: a rule or lesson for every run (his are instructions) · pending: where to pick up (closed: resolved, kept as history)
// done: something already done, not to repeat; key: what it is, stable (a slug, a topic, a URL), one entry per key
// run: the studio's summary of a run. pinned: a done or run entry the agents always see. by: who wrote it last.
export const MEMORY_KINDS = ['note', 'pending', 'done', 'run'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export type MemoryEntry = {id: string; kind: MemoryKind; text: string; key?: string; pinned?: boolean; by: 'agent' | 'creator' | 'studio'; run?: string; created: number; updated: number; closed?: number};
export type MemoryInput = {kind?: unknown; text?: unknown; key?: unknown; pinned?: unknown; closed?: unknown};
// entries: newest first.
export type AutomationMemory = {entries: MemoryEntry[]};
// cloud: the project runs on Reel Studio en la nube (the central motor), not on a computer of his (the web says so).
export type AutomationsView = { project: string; elsewhere: boolean; cloud?: boolean; automations: (Automation & {running: boolean})[]; runs: AutomationRun[]};

/* ───── Fuentes de información (projects/<id>/sources/) ───── */

export type SourceLink = {url: string; label: string};
// The last time an agent went through it (sources.py done). added: new results it saved.
export type SourceRun = {at: number; ok: boolean; added: number; note: string};
// description: what he wants from it, in his words; instructions: for the agent that extracts it (markdown). How to read
// it is always the agent's call, with whatever it has (fetch, RSS, readers, his Chrome when he's there, Apify).
export type Source = {id: string; name: string; description: string; instructions: string; links: SourceLink[]; enabled: boolean; created: number; updated: number; lastRun: SourceRun | null};
// new: not opened yet; read; used: went into an idea or a video; discarded.
export const SOURCE_ITEM_STATES = ['new', 'read', 'used', 'discarded'] as const;
export type SourceItemState = (typeof SOURCE_ITEM_STATES)[number];
// One thing an extraction found. url: its own page (unique within its source); published: the date it came out (YYYY-MM-DD).
export type SourceItem = {id: string; source: string; title: string; url: string; links: SourceLink[]; summary: string; published: string | null; extracted: number; tags: string[]; state: SourceItemState};
export type SourceItemDetail = SourceItem & {markdown: string};
// items/fresh: how many results each source has, and how many not opened yet.
export type SourcesView = {sources: (Source & {items: number; fresh: number})[]; tags: string[]};
export type SourceItemList = {rows: SourceItem[]; total: number};

/* ───── Auditoría (server/fact-audit.ts) ───── */

// Three agents check, each on its own and without seeing the others, that the facts a video's script states are right,
// with sources; then their findings are merged into one report. Per project, in projects/<id>/fact-audit.json.
export type FactVerdict = 'error' | 'matiz' | 'ok'; // wrong · true but missing context or loosely put · checked and right
export type FactSource = {title: string; url: string};
export type FactFinding = {
  id: string;
  claim: string; // the line of the script, quoted
  verdict: FactVerdict;
  explanation: string; // what the sources say
  correction: string; // how to say it right ('' for ok)
  sources: FactSource[];
  agents: number[]; // which reviewers (1–3) flagged or checked it
  disputed: boolean; // the reviewers disagreed on the verdict
  slide?: {id: string; n: number; title: string}; // carousels: the slide the claim is on (matched by its text)
};
export type FactReviewer = {n: number; lens: string; state: 'pending' | 'running' | 'done' | 'error' | 'stopped'; model: string; error: string; claims: number; flagged: number; at: number | null};
// status: how the run went. state: what he did with it (Pendiente, Resuelto, Archivado).
export type FactReportStatus = 'queued' | 'running' | 'done' | 'error' | 'stopped' | 'interrupted';
export type FactReportState = 'open' | 'resolved' | 'archived';
export type FactReport = {
  id: string;
  slug: string;
  kind?: PublicationKind; // absent: a video (reports from before carousels)
  title: string;
  trigger: 'manual' | 'auto';
  script: string; // the script it checked, as it was
  scriptHash: string;
  prompt: string; // his instructions at the time
  created: number;
  finished: number | null;
  status: FactReportStatus;
  state: FactReportState;
  reviewers: FactReviewer[];
  summary: string;
  findings: FactFinding[];
  error: string;
  stale?: boolean; // in the view: the script changed since
};
export type FactAuditSettings = {auto: boolean; prompt: string; model: string; effort: string}; // effort: the reviewers' reasoning effort ('high' by default)
export type FactAuditVideo = {slug: string; kind?: PublicationKind; title: string; script: boolean; updated: number; lastAudit: number | null; stale: boolean; busy: boolean};
export type FactAuditView = {settings: FactAuditSettings; agent: string; models: {id: string; label: string; efforts: string[]}[]; videos: FactAuditVideo[]; reports: FactReport[]};

/* ───── Sync (server/sync.ts, server/sync-queue.ts) ───── */

export type SyncGroupId = 'videos' | 'ideas' | 'settings' | 'sources' | 'reels' | 'research' | 'automations' | 'audit' | 'styles';
// What a project's sync is doing right now, for the socket.
export type SyncActivity = 'idle' | 'running' | 'cloning' | 'done' | 'error' | 'confirm' | 'waiting';
export type SyncGroupSize = {docBytes: number; fileBytes: number; docs: number; files: number};
export type SyncRemoteState = {
  rev: number;
  bytes: number;
  docBytes: number;
  fileBytes: number;
  docs: number;
  files: number;
  groups: Partial<Record<SyncGroupId, SyncGroupSize>>;
  quota: {projectBytes: number; accountBytes: number; accountUsedBytes: number};
  lastSyncedAt: string | null;
  lastSyncedDevice: string | null;
  primaryDeviceId: string | null;
  openConflicts: number;
};
// partial: it finished, but some files stayed out.
export type SyncJobState = 'pending' | 'running' | 'done' | 'partial' | 'error' | 'confirm';
// What actually went wrong, to be able to diagnose it. Never a presigned URL or a token.
export type SyncCause = {where: 'cloud' | 'storage'; kind: 'network' | 'server'; code?: string; message?: string; status?: number; path?: string};
export type SyncFailures = {total: number; groups: {reason: string; count: number; sample: string[]}[]};
export type SyncJobStats = {uploaded: number; downloaded: number; deleted: number; skipped: number; conflicts: number};
export type SyncJob = {
  id: string;
  scope: string; // 'full', 'group:<id>' or 'video:<slug>'
  state: SyncJobState;
  trigger: 'manual' | 'auto';
  created: number;
  started: number | null;
  ended: number | null;
  attempts: number;
  nextAt: number; // pending: not before this
  waiting: string | null; // pending, why it isn't running yet (an agent is working on it, there's no network)
  error: string | null;
  confirmDeletes: boolean;
  deletes: number; // state 'confirm': how many files it would delete in the account
  done: number;
  total: number;
  stats: SyncJobStats | null;
  warnings: string[];
  cause?: SyncCause | null;
  failures?: SyncFailures | null;
};
export type SyncQueue = {jobs: SyncJob[]; history: SyncJob[]};
export type ProjectSyncState = 'local' | 'cloud' | 'synced' | 'changes' | 'conflict' | 'syncing' | 'error';
export type SyncProjectStatus = {id: string; state: ProjectSyncState; up: number; down: number; conflicts: number; done: number; total: number; error: string | null; lastAt: number | null};
export type SyncClone = {cloudId: string; folder: string; running: boolean; done: number; total: number; error: string | null};
export type SyncOverview = {signedIn: boolean; projects: SyncProjectStatus[]; clones: SyncClone[]};
export type SyncDetail = {
  project: string;
  signedIn: boolean;
  linked: boolean;
  online: boolean | null;
  groups: Record<SyncGroupId, boolean>;
  groupsAt: Partial<Record<SyncGroupId, number>>;
  lastAt: number | null;
  first: boolean; // the first full sync hasn't been started yet
  status: SyncProjectStatus;
  queue: SyncQueue;
  remote: SyncRemoteState | null;
  primary: {deviceId: string; elsewhere: boolean};
};
export type SyncPreview = {files: number; bytes: number; groups: Partial<Record<SyncGroupId, {files: number; bytes: number}>>};
export type SyncConflict = {
  id: string;
  channel: 'project' | 'shared';
  path: string;
  winnerDevice: string | null;
  winnerMtime: number | null;
  loserDevice: string | null;
  loserMtime: number | null;
  loserDeleted: boolean;
  loserStorage: 'doc' | 'blob' | null;
  created: string | null;
};

// Publicar: one time a version of a video went to Instagram from here (videos/<slug>/publicaciones.json). The account
// has the truth; this is what was sent and its last known state. scheduledAt null: as soon as it was uploaded.
export type PublicationStatus = 'uploading' | 'scheduled' | 'processing' | 'publishing' | 'published' | 'error' | 'canceled';
export type VideoPublication = {
  id: string;
  version: string;
  account: string;
  scheduledAt: string | null;
  createdAt: string;
  status: PublicationStatus;
  error: string | null;
  permalink: string | null;
};
// account: the project's Instagram account (null: none chosen); cover: out/miniatura.* exists and goes as the cover.
export type VideoPublications = {signedIn: boolean; account: string | null; caption: string; cover: boolean; items: VideoPublication[]};
// Publicaciones programadas: every publication of the project's videos and carousels, on its day (scheduledAt, or when
// it was sent). caption: its caption.md now (what it was sent with isn't kept).
export type CalendarPublication = VideoPublication & {slug: string; kind: PublicationKind; title: string; cover: string | null; caption: string; at: string};
export type PublishInput = {version: string; scheduledAt: string | null; shareToFeed: boolean};
