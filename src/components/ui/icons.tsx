/**
 * Alevr's unified icon set. The ONLY module in the web app that call sites
 * import a glyph from: every component, page, menu, and dialog draws here.
 *
 * UNIFIED OPTICAL SYSTEM (Lucide 24x24 geometry, exact 1.5px stroke ladder):
 *   - <= 13px : 1.25px optical stroke (prevents chunky 12px chevrons/pins)
 *   - 14–20px : 1.5px  optical stroke (exact uniform weight across every
 *               sidebar, toolbar, composer, menu, and settings control)
 *   - 21–28px : 1.75px optical stroke
 *   - > 28px  : proportional (px * 0.068, capped at 2.25px)
 *
 * NAMES ARE STABLE. Every `export const Name = glyph("concept", "DisplayName")`
 * keeps its exact concept identifier so `scripts/generate-native-icons.mjs`
 * stays 100% in sync with macOS/iOS `.symbolset` catalogs while the web renders
 * one razor-sharp, optically balanced icon family.
 *
 * Server-component safe: pure static SVG markup, zero hooks, zero context.
 */
import type { ComponentPropsWithoutRef, JSX, Ref } from "react";
import * as Lucide from "lucide-react";

import { cn } from "@/lib/utils";

/** Kept for call sites written against the previous set; the family has one weight and an "on" drawing. */
export type IconWeight = "thin" | "light" | "regular" | "bold" | "fill" | "duotone";

/** Kept for call sites written against the previous set. Motion is handled via CSS opt-in. */
export type IconMotion =
  | "nudge-r"
  | "nudge-l"
  | "nudge-u"
  | "nudge-d"
  | "nudge-ne"
  | "turn"
  | "spin"
  | "cw"
  | "ccw"
  | "tilt"
  | "lift"
  | "pop"
  | "parts";

export type IconProps = Omit<ComponentPropsWithoutRef<"svg">, "fill" | "strokeWidth"> & {
  ref?: Ref<SVGSVGElement>;
  /** Pixel size of the box when no class sizes it. Defaults to 16 for crisp interface controls. */
  size?: number | string;
  /** `fill` asks for the drawing's "on" form. Other weights render in the optical stroke ladder. */
  weight?: IconWeight;
  /** Accepted for old call sites; the family's optical stroke ladder keeps every glyph uniform. */
  strokeWidth?: number | string;
  absoluteStrokeWidth?: boolean;
  /** Any non-`none` value asks for the "on" form, as `weight="fill"` does. */
  fill?: string;
  /** Accepted for old call sites and ignored: motion is opt-in on the control. */
  motion?: IconMotion | "none";
  /** Draws the glyph mirrored left to right. */
  mirrored?: boolean;
  alt?: string;
};

/** The type of anything this module exports. Use it wherever a component takes an icon as a prop. */
export type IconComponent = ((props: IconProps) => JSX.Element) & { displayName?: string };

const FILLED = /(?:^|\s)(?:[\w-]+:)*fill-(?!none(?:\s|$))[a-z]/;
const PX: Record<string, number> = {
  "2": 8,
  "2.5": 10,
  "3": 12,
  "3.5": 14,
  "4": 16,
  "4.5": 18,
  "5": 20,
  "5.5": 22,
  "6": 24,
  "7": 28,
  "8": 32,
  "9": 36,
  "10": 40,
  "11": 44,
  "12": 48,
};

/** Concepts that support a solid filled "on" form when weight="fill" or fill-current is passed. */
const FILLABLE_CONCEPTS = new Set([
  "pin",
  "star",
  "square",
  "stop",
  "circle",
  "play",
  "pause",
  "bookmark",
  "thumbs-up",
  "thumbs-down",
  "chat",
]);

/** The size a class asks for (`size-4`, `h-5 w-5`, `size-[18px]`, `size-[1.125rem]`), ignoring variant-prefixed classes. */
function classSize(className: string | undefined): number | undefined {
  if (!className) return undefined;
  for (const token of className.split(/\s+/)) {
    if (token.includes(":")) continue;
    const m = /^(?:size|h|w)-(?:(\d+(?:\.\d+)?)|\[(\d+(?:\.\d+)?)(px|rem)\])$/.exec(token);
    if (!m) continue;
    if (m[2]) return m[3] === "rem" ? Number(m[2]) * 16 : Number(m[2]);
    const px = PX[m[1]];
    if (px) return px;
  }
  return undefined;
}

function numeric(value: number | string | undefined): number | undefined {
  if (value == null) return undefined;
  const n = typeof value === "number" ? value : Number.parseFloat(value);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Optical stroke width in 24-unit viewBox coordinates so every interface icon
 * renders with identical crisp visual weight:
 *   - <= 13px : 1.25px screen stroke
 *   - 14–20px : 1.50px screen stroke
 *   - 21–28px : 1.75px screen stroke
 *   - > 28px  : proportional (capped at 2.25px)
 */
function lineFor(px: number): number {
  const safePx = Math.max(8, px);
  const target =
    safePx <= 13 ? 1.25 : safePx <= 20 ? 1.5 : safePx <= 28 ? 1.75 : Math.min(2.25, safePx * 0.068);
  return Math.round(((target * 24) / safePx) * 1000) / 1000;
}

type LucideSvg = Lucide.LucideIcon;

/** Map every displayName to its optically uniform Lucide 24x24 icon. */
const BY_DISPLAY: Record<string, LucideSvg> = {
  // Places
  JunoChat: Lucide.MessageCircle,
  JunoCode: Lucide.Code2,
  JunoDesign: Lucide.Shapes,
  JunoLibrary: Lucide.BookMarked,
  JunoProjects: Lucide.Folder,
  JunoActivity: Lucide.Activity,
  JunoAgents: Lucide.Users,
  JunoOrbit: Lucide.Orbit,

  // Call controls
  CallMic: Lucide.Mic,
  CallMicOff: Lucide.MicOff,
  CallSettings: Lucide.SlidersHorizontal,
  CallStop: Lucide.Square,
  CallEnd: Lucide.PhoneOff,

  // Direction & navigation
  ChevronDown: Lucide.ChevronDown,
  ChevronUp: Lucide.ChevronUp,
  ChevronLeft: Lucide.ChevronLeft,
  ChevronRight: Lucide.ChevronRight,
  ChevronsUpDown: Lucide.ChevronsUpDown,
  ArrowLeft: Lucide.ArrowLeft,
  ArrowRight: Lucide.ArrowRight,
  ArrowUp: Lucide.ArrowUp,
  ArrowDown: Lucide.ArrowDown,
  AtSign: Lucide.AtSign,
  CornerDownLeft: Lucide.CornerDownLeft,
  ArrowUpRight: Lucide.ArrowUpRight,
  ArrowUpToLine: Lucide.ArrowUpToLine,
  ArrowDownToLine: Lucide.ArrowDownToLine,
  CornerDownRight: Lucide.CornerDownRight,
  ExternalLink: Lucide.ExternalLink,
  LogOut: Lucide.LogOut,
  Undo2: Lucide.Undo2,
  Redo2: Lucide.Redo2,
  RefreshCw: Lucide.RefreshCw,
  RotateCcw: Lucide.RotateCcw,
  Repeat: Lucide.Repeat,
  History: Lucide.History,
  Maximize2: Lucide.Maximize2,
  Minimize2: Lucide.Minimize2,
  UnfoldVertical: Lucide.UnfoldVertical,
  FoldVertical: Lucide.FoldVertical,
  WrapText: Lucide.WrapText,
  Menu: Lucide.Menu,
  MoreHorizontal: Lucide.MoreHorizontal,
  GripVertical: Lucide.GripVertical,
  PanelLeft: Lucide.PanelLeft,
  PanelLeftOpen: Lucide.PanelLeftOpen,
  PanelLeftClose: Lucide.PanelLeftClose,
  SidebarOpen: Lucide.PanelLeftOpen,
  SidebarClose: Lucide.PanelLeftClose,
  PanelRightOpen: Lucide.PanelRightOpen,
  PanelRightClose: Lucide.PanelRightClose,

  // Actions
  Plus: Lucide.Plus,
  Minus: Lucide.Minus,
  X: Lucide.X,
  Check: Lucide.Check,
  Copy: Lucide.Copy,
  Trash2: Lucide.Trash2,
  Archive: Lucide.Archive,
  ArchiveRestore: Lucide.ArchiveRestore,
  Download: Lucide.Download,
  Upload: Lucide.Upload,
  UploadCloud: Lucide.UploadCloud,
  FileUp: Lucide.FileUp,
  Save: Lucide.Save,
  Send: Lucide.Send,
  Share2: Lucide.Share2,
  Printer: Lucide.Printer,
  Search: Lucide.Search,
  SearchX: Lucide.SearchX,
  TextSearch: Lucide.TextSearch,
  FileSearch: Lucide.FileSearch,
  Pencil: Lucide.Pencil,
  Edit3: Lucide.Edit3,
  SquarePen: Lucide.SquarePen,
  NotebookPen: Lucide.NotebookPen,
  PenTool: Lucide.PenTool,
  Eraser: Lucide.Eraser,
  Pin: Lucide.Pin,
  PinOff: Lucide.PinOff,
  Star: Lucide.Star,
  BookmarkPlus: Lucide.BookmarkPlus,
  ThumbsUp: Lucide.ThumbsUp,
  ThumbsDown: Lucide.ThumbsDown,
  Link2: Lucide.Link2,
  Link2Off: Lucide.Link2Off,
  Crop: Lucide.Crop,
  Scan: Lucide.Scan,
  ListPlus: Lucide.ListPlus,
  ListMinus: Lucide.ListMinus,
  ArrowUpCircle: Lucide.ArrowUpCircle,

  // Media & voice
  Play: Lucide.Play,
  PlayCircle: Lucide.PlayCircle,
  Pause: Lucide.Pause,
  PauseCircle: Lucide.PauseCircle,
  StopCircle: Lucide.StopCircle,
  Square: Lucide.Square,
  SkipBack: Lucide.SkipBack,
  Mic: Lucide.Mic,
  MicOff: Lucide.MicOff,
  AudioLines: Lucide.AudioLines,
  Volume2: Lucide.Volume2,
  PhoneOff: Lucide.PhoneOff,
  Radio: Lucide.Radio,
  Video: Lucide.Video,
  Film: Lucide.Film,
  Camera: Lucide.Camera,
  Music2: Lucide.Music2,
  Image: Lucide.Image,
  ImagePlus: Lucide.ImagePlus,
  ImageOff: Lucide.ImageOff,
  MonitorUp: Lucide.MonitorUp,
  MonitorX: Lucide.MonitorX,

  // Objects & places
  MessageCircle: Lucide.MessageCircle,
  MessageCircleQuestion: Lucide.MessageCircleQuestion,
  MessageSquare: Lucide.MessageSquare,
  MessageSquareText: Lucide.MessageSquareText,
  MessageSquarePlus: Lucide.MessageSquarePlus,
  MessagesSquare: Lucide.MessagesSquare,
  TextQuote: Lucide.TextQuote,
  Folder: Lucide.Folder,
  FolderClosed: Lucide.FolderClosed,
  FolderOpen: Lucide.FolderOpen,
  FolderCode: Lucide.FolderCode,
  FolderInput: Lucide.FolderInput,
  FolderLock: Lucide.FolderLock,
  FolderKanban: Lucide.FolderKanban,
  FileText: Lucide.FileText,
  FilePlus: Lucide.FilePlus,
  Calculator: Lucide.Calculator,
  FileCode: Lucide.FileCode,
  FileCode2: Lucide.FileCode2,
  FileSpreadsheet: Lucide.FileSpreadsheet,
  Paperclip: Lucide.Paperclip,
  Inbox: Lucide.Inbox,
  Bell: Lucide.Bell,
  Mail: Lucide.Mail,
  MailWarning: Lucide.MailWarning,
  BookOpen: Lucide.BookOpen,
  ScrollText: Lucide.ScrollText,
  ReceiptText: Lucide.ReceiptText,
  Layers: Lucide.Layers,
  Layers3: Lucide.Layers3,
  Boxes: Lucide.Boxes,
  Component: Lucide.Component,
  Shapes: Lucide.Shapes,
  Frame: Lucide.Frame,
  Group: Lucide.Group,
  SquareDashed: Lucide.SquareDashed,
  SquareDashedMousePointer: Lucide.SquareDashedMousePointer,
  MousePointer2: Lucide.MousePointer2,
  Crosshair: Lucide.Crosshair,
  Hand: Lucide.Hand,
  Type: Lucide.Type,
  LayoutGrid: Lucide.LayoutGrid,
  LayoutTemplate: Lucide.LayoutTemplate,
  Columns2: Lucide.Columns2,
  List: Lucide.List,
  ListChecks: Lucide.ListChecks,
  ListTodo: Lucide.ListTodo,
  Table: Lucide.Table,
  Table2: Lucide.Table2,
  Presentation: Lucide.Presentation,
  Map: Lucide.Map,
  Globe: Lucide.Globe,
  Cloud: Lucide.Cloud,
  Database: Lucide.Database,
  Cpu: Lucide.Cpu,
  Cube: Lucide.Box,
  Monitor: Lucide.Monitor,
  Laptop: Lucide.Laptop,
  Smartphone: Lucide.Smartphone,
  Tablet: Lucide.Tablet,
  Keyboard: Lucide.Keyboard,
  Terminal: Lucide.Terminal,
  Code2: Lucide.Code2,
  Braces: Lucide.Braces,
  GitBranch: Lucide.GitBranch,
  GitFork: Lucide.GitFork,
  GitCompare: Lucide.GitCompare,
  GitPullRequest: Lucide.GitPullRequest,
  GitPullRequestDraft: Lucide.GitPullRequestDraft,
  Plug: Lucide.Plug,
  Wrench: Lucide.Wrench,
  Settings: Lucide.Settings,
  Settings2: Lucide.Settings2,
  SlidersHorizontal: Lucide.SlidersHorizontal,
  Workflow: Lucide.Workflow,
  Bot: Lucide.Bot,
  Brain: Lucide.Brain,
  Telescope: Lucide.Telescope,
  Sparkles: Lucide.Sparkles,
  Zap: Lucide.Zap,
  Flame: Lucide.Flame,
  PartyPopper: Lucide.PartyPopper,
  Megaphone: Lucide.Megaphone,
  GraduationCap: Lucide.GraduationCap,
  BriefcaseBusiness: Lucide.BriefcaseBusiness,
  Target: Lucide.Target,
  Coins: Lucide.Coins,
  CreditCard: Lucide.CreditCard,
  Sigma: Lucide.Sigma,
  Slash: Lucide.Slash,
  Activity: Lucide.Activity,
  Timer: Lucide.Timer,
  Clock: Lucide.Clock,
  CalendarClock: Lucide.CalendarClock,

  // People, access & appearance
  User: Lucide.User,
  Users: Lucide.Users,
  UserPen: Lucide.UserPen,
  KeyRound: Lucide.KeyRound,
  Fingerprint: Lucide.Fingerprint,
  Lock: Lucide.Lock,
  LockOpen: Lucide.LockOpen,
  ShieldCheck: Lucide.ShieldCheck,
  ShieldAlert: Lucide.ShieldAlert,
  ShieldOff: Lucide.ShieldOff,
  Eye: Lucide.Eye,
  EyeOff: Lucide.EyeOff,
  Sun: Lucide.Sun,
  Moon: Lucide.Moon,

  // Status
  Loader2: Lucide.Loader2,
  Circle: Lucide.Circle,
  CircleDashed: Lucide.CircleDashed,
  CheckCircle2: Lucide.CheckCircle2,
  XCircle: Lucide.XCircle,
  AlertCircle: Lucide.AlertCircle,
  AlertTriangle: Lucide.AlertTriangle,
  TriangleAlert: Lucide.TriangleAlert,
  Info: Lucide.Info,
  HelpCircle: Lucide.HelpCircle,
  BadgeCheck: Lucide.BadgeCheck,
  Ban: Lucide.Ban,
  CircleSlash: Lucide.CircleSlash,
  WifiOff: Lucide.WifiOff,

  // Design editor alignment
  AlignStartHorizontal: Lucide.AlignStartHorizontal,
  AlignCenterHorizontal: Lucide.AlignCenterHorizontal,
  AlignEndHorizontal: Lucide.AlignEndHorizontal,
  AlignStartVertical: Lucide.AlignStartVertical,
  AlignCenterVertical: Lucide.AlignCenterVertical,
  AlignEndVertical: Lucide.AlignEndVertical,
  AlignHorizontalDistributeCenter: Lucide.AlignHorizontalDistributeCenter,
  AlignVerticalDistributeCenter: Lucide.AlignVerticalDistributeCenter,
};

function glyph(concept: string, displayName: string): IconComponent {
  const BaseIcon: LucideSvg = BY_DISPLAY[displayName] ?? Lucide.Circle;
  const fillable = FILLABLE_CONCEPTS.has(concept);

  function AlevrGlyph({
    ref,
    className,
    size,
    weight,
    strokeWidth: _strokeWidth,
    absoluteStrokeWidth: _absoluteStrokeWidth,
    fill,
    motion: _motion,
    mirrored,
    alt,
    style,
    ...rest
  }: IconProps) {
    const labelled = rest["aria-label"] != null || rest["aria-labelledby"] != null || alt != null;
    const on =
      weight === "fill" ||
      (fill != null && fill !== "none" && fill !== "transparent") ||
      (className != null && FILLED.test(className));
    const px = classSize(className) ?? numeric(size) ?? 20;
    return (
      <BaseIcon
        ref={ref}
        size={px}
        strokeWidth={lineFor(px)}
        fill={on && fillable ? "currentColor" : "none"}
        strokeLinecap="round"
        strokeLinejoin="round"
        className={cn("icon ag", className)}
        style={mirrored ? { transform: "scaleX(-1)", ...style } : style}
        data-glyph={displayName}
        data-on={on && fillable ? "" : undefined}
        {...rest}
        role={labelled ? "img" : undefined}
        aria-hidden={labelled ? undefined : true}
        aria-label={rest["aria-label"] ?? alt}
      />
    );
  }
  AlevrGlyph.displayName = displayName;
  return AlevrGlyph;
}

// ---------------------------------------------------------------------------
// Alevr's places.
// ---------------------------------------------------------------------------

export const JunoChat = glyph("chat", "JunoChat");
export const JunoCode = glyph("code", "JunoCode");
export const JunoDesign = glyph("design", "JunoDesign");
export const JunoLibrary = glyph("library", "JunoLibrary");
export const JunoProjects = glyph("projects", "JunoProjects");
export const JunoActivity = glyph("activity-feed", "JunoActivity");
/** Agents (Alevr Orbit): teammates. An individual agent in a run is `Bot`. */
export const JunoAgents = glyph("crew", "JunoAgents");
/** Orbit, where your agents live: clean elliptical ring. Static, never a spinner. */
export const JunoOrbit = glyph("orbit", "JunoOrbit");

// The voice call's controls.
export const CallMic = glyph("mic", "CallMic");
export const CallMicOff = glyph("mic-off", "CallMicOff");
export const CallSettings = glyph("customize", "CallSettings");
export const CallStop = glyph("stop", "CallStop");
export const CallEnd = glyph("end-call", "CallEnd");

// ---------------------------------------------------------------------------
// Direction and navigation.
// ---------------------------------------------------------------------------

export const ChevronDown = glyph("chevron-down", "ChevronDown");
export const ChevronUp = glyph("chevron-up", "ChevronUp");
export const ChevronLeft = glyph("chevron-left", "ChevronLeft");
export const ChevronRight = glyph("chevron-right", "ChevronRight");
export const ChevronsUpDown = glyph("chevrons-up-down", "ChevronsUpDown");

export const ArrowLeft = glyph("arrow-left", "ArrowLeft");
export const ArrowRight = glyph("arrow-right", "ArrowRight");
export const ArrowUp = glyph("arrow-up", "ArrowUp");
export const ArrowDown = glyph("arrow-down", "ArrowDown");
export const AtSign = glyph("at", "AtSign");
export const CornerDownLeft = glyph("enter", "CornerDownLeft");
export const ArrowUpRight = glyph("arrow-up-right", "ArrowUpRight");
export const ArrowUpToLine = glyph("arrow-up-line", "ArrowUpToLine");
export const ArrowDownToLine = glyph("arrow-down-line", "ArrowDownToLine");
export const CornerDownRight = glyph("corner-down-right", "CornerDownRight");
export const ExternalLink = glyph("external", "ExternalLink");
export const LogOut = glyph("sign-out", "LogOut");
export const Undo2 = glyph("undo", "Undo2");
export const Redo2 = glyph("redo", "Redo2");
export const RefreshCw = glyph("refresh", "RefreshCw");
export const RotateCcw = glyph("retry", "RotateCcw");
export const Repeat = glyph("repeat", "Repeat");
export const History = glyph("history", "History");
export const Maximize2 = glyph("expand", "Maximize2");
export const Minimize2 = glyph("collapse", "Minimize2");
export const UnfoldVertical = glyph("unfold", "UnfoldVertical");
export const FoldVertical = glyph("fold", "FoldVertical");
export const WrapText = glyph("enter", "WrapText");
export const Menu = glyph("menu", "Menu");
export const MoreHorizontal = glyph("more", "MoreHorizontal");
export const GripVertical = glyph("grip", "GripVertical");
export const PanelLeft = glyph("sidebar", "PanelLeft");
export const PanelLeftOpen = glyph("sidebar", "PanelLeftOpen");
export const PanelLeftClose = glyph("sidebar", "PanelLeftClose");
export const SidebarOpen = glyph("sidebar", "SidebarOpen");
export const SidebarClose = glyph("sidebar", "SidebarClose");
export const PanelRightOpen = glyph("panel-right", "PanelRightOpen");
export const PanelRightClose = glyph("panel-right", "PanelRightClose");
export const PanelRight = PanelRightOpen;

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

export const Plus = glyph("plus", "Plus");
export const Minus = glyph("minus", "Minus");
export const X = glyph("close", "X");
export const Check = glyph("check", "Check");
export const Copy = glyph("copy", "Copy");
export const Trash2 = glyph("trash", "Trash2");
export const Archive = glyph("archive", "Archive");
export const ArchiveRestore = glyph("unarchive", "ArchiveRestore");
export const Download = glyph("download", "Download");
export const Upload = glyph("upload", "Upload");
export const UploadCloud = glyph("cloud-upload", "UploadCloud");
export const FileUp = glyph("file-upload", "FileUp");
export const Save = glyph("save", "Save");
export const Send = glyph("send", "Send");
export const Share2 = glyph("share", "Share2");
export const Printer = glyph("printer", "Printer");
export const Search = glyph("search", "Search");
export const SearchX = glyph("search", "SearchX");
export const TextSearch = glyph("research", "TextSearch");
export const FileSearch = glyph("research", "FileSearch");
export const Pencil = glyph("edit", "Pencil");
export const Edit3 = glyph("edit", "Edit3");
export const SquarePen = glyph("edit", "SquarePen");
export const NotebookPen = glyph("memory", "NotebookPen");
export const PenTool = glyph("design", "PenTool");
export const Eraser = glyph("eraser", "Eraser");
export const Pin = glyph("pin", "Pin");
export const PinOff = glyph("unpin", "PinOff");
export const Star = glyph("star", "Star");
export const BookmarkPlus = glyph("bookmark", "BookmarkPlus");
export const ThumbsUp = glyph("thumbs-up", "ThumbsUp");
export const ThumbsDown = glyph("thumbs-down", "ThumbsDown");
export const Link2 = glyph("link", "Link2");
export const Link2Off = glyph("link-off", "Link2Off");
export const Crop = glyph("crop", "Crop");
export const Scan = glyph("screenshot", "Scan");
export const ListPlus = glyph("list-plus", "ListPlus");
export const ListMinus = glyph("list-minus", "ListMinus");
export const ArrowUpCircle = glyph("upgrade", "ArrowUpCircle");

// ---------------------------------------------------------------------------
// Media and voice
// ---------------------------------------------------------------------------

export const Play = glyph("play", "Play");
export const PlayCircle = glyph("run", "PlayCircle");
export const Pause = glyph("pause", "Pause");
export const PauseCircle = glyph("pause-circle", "PauseCircle");
export const StopCircle = glyph("stop-circle", "StopCircle");
export const Square = glyph("square", "Square");
export const SkipBack = glyph("skip-back", "SkipBack");
export const Mic = glyph("mic", "Mic");
export const MicOff = glyph("mic-off", "MicOff");
export const AudioLines = glyph("voice", "AudioLines");
export const Volume2 = glyph("read-aloud", "Volume2");
export const PhoneOff = glyph("end-call", "PhoneOff");
export const Radio = glyph("broadcast", "Radio");
export const Video = glyph("video", "Video");
export const Film = glyph("film", "Film");
export const Camera = glyph("camera", "Camera");
export const Music2 = glyph("music", "Music2");
export const Image = glyph("image", "Image");
export const ImageIcon = Image;
export const ImagePlus = glyph("image-plus", "ImagePlus");
export const ImageOff = glyph("image-off", "ImageOff");
export const MonitorUp = glyph("screen-share", "MonitorUp");
export const MonitorX = glyph("screen-off", "MonitorX");

// ---------------------------------------------------------------------------
// Objects and places
// ---------------------------------------------------------------------------

export const MessageCircle = glyph("chat", "MessageCircle");
export const MessageCircleQuestion = glyph("chat-question", "MessageCircleQuestion");
export const MessageSquare = glyph("chat", "MessageSquare");
export const MessageSquareText = glyph("chat", "MessageSquareText");
export const MessageSquarePlus = glyph("new-chat", "MessageSquarePlus");
export const MessagesSquare = glyph("chats", "MessagesSquare");
export const TextQuote = glyph("citation", "TextQuote");
export const Folder = glyph("folder", "Folder");
export const FolderClosed = glyph("folder", "FolderClosed");
export const FolderOpen = glyph("folder-open", "FolderOpen");
export const FolderCode = glyph("folder-code", "FolderCode");
export const FolderInput = glyph("folder-move", "FolderInput");
export const FolderLock = glyph("folder-lock", "FolderLock");
export const FolderKanban = glyph("grid", "FolderKanban");
export const FileText = glyph("document", "FileText");
export const FilePlus = glyph("file-plus", "FilePlus");
export const Calculator = glyph("calculator", "Calculator");
export const FileCode = glyph("file-code", "FileCode");
export const FileCode2 = glyph("file-code", "FileCode2");
export const FileSpreadsheet = glyph("sheet", "FileSpreadsheet");
export const Paperclip = glyph("attach", "Paperclip");
export const Inbox = glyph("inbox", "Inbox");
export const Bell = glyph("bell", "Bell");
export const Mail = glyph("mail", "Mail");
export const MailWarning = glyph("mail", "MailWarning");
export const BookOpen = glyph("sources", "BookOpen");
export const ScrollText = glyph("instructions", "ScrollText");
export const ReceiptText = glyph("receipt", "ReceiptText");
export const Layers = glyph("layers", "Layers");
export const Layers3 = glyph("layers", "Layers3");
export const Boxes = glyph("zip", "Boxes");
export const Component = glyph("component", "Component");
export const Shapes = glyph("appearance", "Shapes");
export const Frame = glyph("frame", "Frame");
export const Group = glyph("group", "Group");
export const SquareDashed = glyph("selection", "SquareDashed");
export const SquareDashedMousePointer = glyph("select-area", "SquareDashedMousePointer");
export const MousePointer2 = glyph("pointer", "MousePointer2");
export const Crosshair = glyph("crosshair", "Crosshair");
export const Hand = glyph("hand", "Hand");
export const Type = glyph("type", "Type");
export const LayoutGrid = glyph("grid", "LayoutGrid");
export const LayoutTemplate = glyph("layout", "LayoutTemplate");
export const Columns2 = glyph("columns", "Columns2");
export const List = glyph("list", "List");
export const ListChecks = glyph("plan", "ListChecks");
export const ListTodo = glyph("plan", "ListTodo");
export const Table = glyph("sheet", "Table");
export const Table2 = glyph("sheet", "Table2");
export const Presentation = glyph("deck", "Presentation");
export const Map = glyph("map", "Map");
export const Globe = glyph("globe", "Globe");
export const Cloud = glyph("cloud", "Cloud");
export const Database = glyph("database", "Database");
export const Cpu = glyph("computer", "Cpu");
export const Cube = glyph("cube", "Cube");
export const Monitor = glyph("computer", "Monitor");
export const Laptop = glyph("laptop", "Laptop");
export const Smartphone = glyph("phone", "Smartphone");
export const Tablet = glyph("tablet", "Tablet");
export const Keyboard = glyph("keyboard", "Keyboard");
export const Terminal = glyph("terminal", "Terminal");
export const Code2 = glyph("code", "Code2");
export const Braces = glyph("braces", "Braces");
export const GitBranch = glyph("branch", "GitBranch");
export const GitFork = glyph("fork", "GitFork");
export const GitCompare = glyph("diff", "GitCompare");
export const GitPullRequest = glyph("pull-request", "GitPullRequest");
export const GitPullRequestDraft = glyph("pull-request", "GitPullRequestDraft");
export const Plug = glyph("app", "Plug");
export const Wrench = glyph("wrench", "Wrench");
export const Settings = glyph("settings", "Settings");
export const Settings2 = glyph("customize", "Settings2");
export const SlidersHorizontal = glyph("customize", "SlidersHorizontal");
export const Workflow = glyph("workflow", "Workflow");
export const Bot = glyph("agent", "Bot");
export const Brain = glyph("thought", "Brain");
export const Telescope = glyph("deep-field", "Telescope");
export const Sparkles = glyph("star", "Sparkles");
export const Zap = glyph("bolt", "Zap");
export const Flame = glyph("bolt", "Flame");
export const PartyPopper = glyph("success", "PartyPopper");
export const Megaphone = glyph("megaphone", "Megaphone");
export const GraduationCap = glyph("learn", "GraduationCap");
export const BriefcaseBusiness = glyph("folder", "BriefcaseBusiness");
export const Target = glyph("target", "Target");
export const Coins = glyph("coins", "Coins");
export const CreditCard = glyph("billing", "CreditCard");
export const Sigma = glyph("sigma", "Sigma");
export const Slash = glyph("line", "Slash");
export const Activity = glyph("activity", "Activity");
export const Timer = glyph("timer", "Timer");
export const Clock = glyph("clock", "Clock");
export const CalendarClock = glyph("calendar", "CalendarClock");

// ---------------------------------------------------------------------------
// People, access and appearance
// ---------------------------------------------------------------------------

export const User = glyph("profile", "User");
export const Users = glyph("people", "Users");
export const UserPen = glyph("profile-edit", "UserPen");
export const KeyRound = glyph("key", "KeyRound");
export const Fingerprint = glyph("fingerprint", "Fingerprint");
export const Lock = glyph("lock", "Lock");
export const LockOpen = glyph("unlock", "LockOpen");
export const ShieldCheck = glyph("shield", "ShieldCheck");
export const ShieldAlert = glyph("shield-alert", "ShieldAlert");
export const ShieldOff = glyph("shield-off", "ShieldOff");
export const Eye = glyph("eye", "Eye");
export const EyeOff = glyph("eye-off", "EyeOff");
export const Sun = glyph("sun", "Sun");
export const Moon = glyph("moon", "Moon");

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

export const Loader2 = glyph("loader", "Loader2");
export const Circle = glyph("circle", "Circle");
export const CircleDashed = glyph("circle-dashed", "CircleDashed");
export const CheckCircle2 = glyph("success", "CheckCircle2");
export const XCircle = glyph("error-circle", "XCircle");
export const AlertCircle = glyph("alert", "AlertCircle");
export const AlertTriangle = glyph("warning", "AlertTriangle");
export const TriangleAlert = glyph("warning", "TriangleAlert");
export const Info = glyph("info", "Info");
export const HelpCircle = glyph("help", "HelpCircle");
export const BadgeCheck = glyph("verified", "BadgeCheck");
export const Ban = glyph("ban", "Ban");
export const CircleSlash = glyph("ban", "CircleSlash");
export const WifiOff = glyph("offline", "WifiOff");

// ---------------------------------------------------------------------------
// Design editor alignment
// ---------------------------------------------------------------------------

export const AlignStartHorizontal = glyph("align-top", "AlignStartHorizontal");
export const AlignCenterHorizontal = glyph("align-middle", "AlignCenterHorizontal");
export const AlignEndHorizontal = glyph("align-bottom", "AlignEndHorizontal");
export const AlignStartVertical = glyph("align-left", "AlignStartVertical");
export const AlignCenterVertical = glyph("align-center", "AlignCenterVertical");
export const AlignEndVertical = glyph("align-right", "AlignEndVertical");
export const AlignHorizontalDistributeCenter = glyph("distribute-horizontal", "AlignHorizontalDistributeCenter");
export const AlignVerticalDistributeCenter = glyph("distribute-vertical", "AlignVerticalDistributeCenter");

// ---------------------------------------------------------------------------
// String-keyed lookup for Code v2 / dynamic icon callers (replaces juno-icons)
// ---------------------------------------------------------------------------

const GitCommitIcon = glyph("commit", "GitBranch");
const FolderPlusIcon = glyph("folder-plus", "Folder");
const MoreVerticalIcon = glyph("more-vertical", "MoreHorizontal");

const BY_NAME: Record<string, IconComponent> = {
  activity: Activity,
  agent: Bot,
  agents: JunoAgents,
  alert: AlertCircle,
  "alert-circle": AlertCircle,
  app: Plug,
  archive: Archive,
  "arrow-down": ArrowDown,
  "arrow-left": ArrowLeft,
  "arrow-right": ArrowRight,
  "arrow-up": ArrowUp,
  "arrow-up-right": ArrowUpRight,
  "ask-first": ShieldCheck,
  attach: Paperclip,
  bell: Bell,
  billing: CreditCard,
  block: Ban,
  bolt: Zap,
  bookmark: BookmarkPlus,
  braces: Braces,
  branch: GitBranch,
  browser: Globe,
  calculator: Calculator,
  calendar: CalendarClock,
  camera: Camera,
  card: CreditCard,
  chat: JunoChat,
  "chat-question": MessageCircleQuestion,
  chats: MessagesSquare,
  check: Check,
  "check-circle": CheckCircle2,
  "chevron-down": ChevronDown,
  "chevron-left": ChevronLeft,
  "chevron-right": ChevronRight,
  "chevron-up": ChevronUp,
  "chevrons-up-down": ChevronsUpDown,
  circle: Circle,
  "circle-dashed": CircleDashed,
  clock: Clock,
  close: X,
  cloud: Cloud,
  code: Code2,
  coins: Coins,
  columns: Columns2,
  commit: GitCommitIcon,
  component: Component,
  computer: Monitor,
  copy: Copy,
  crop: Crop,
  customize: SlidersHorizontal,
  database: Database,
  delete: Trash2,
  design: JunoDesign,
  diff: GitCompare,
  dir: Folder,
  document: FileText,
  download: Download,
  edit: Pencil,
  "error-circle": XCircle,
  external: ExternalLink,
  eye: Eye,
  "eye-off": EyeOff,
  file: FileText,
  "file-code": FileCode,
  "file-plus": FilePlus,
  "file-tree": FolderKanban,
  files: Layers,
  film: Film,
  fingerprint: Fingerprint,
  fold: FoldVertical,
  folder: Folder,
  "folder-code": FolderCode,
  "folder-lock": FolderLock,
  "folder-open": FolderOpen,
  "folder-plus": FolderPlusIcon,
  fork: GitFork,
  globe: Globe,
  grid: LayoutGrid,
  hand: Hand,
  help: HelpCircle,
  history: History,
  image: Image,
  inbox: Inbox,
  info: Info,
  instructions: ScrollText,
  key: KeyRound,
  keyboard: Keyboard,
  laptop: Laptop,
  layers: Layers,
  library: JunoLibrary,
  link: Link2,
  list: List,
  loader: Loader2,
  loading: Loader2,
  lock: Lock,
  mail: Mail,
  map: Map,
  memory: NotebookPen,
  menu: Menu,
  mic: Mic,
  "mic-off": MicOff,
  minus: Minus,
  moon: Moon,
  more: MoreHorizontal,
  "more-vertical": MoreVerticalIcon,
  music: Music2,
  "new-chat": MessageSquarePlus,
  offline: WifiOff,
  orbit: JunoOrbit,
  "panel-left": PanelLeft,
  "panel-right": PanelRightOpen,
  pause: Pause,
  phone: Smartphone,
  pin: Pin,
  plan: ListChecks,
  play: Play,
  plug: Plug,
  plus: Plus,
  printer: Printer,
  profile: User,
  progress: Loader2,
  projects: JunoProjects,
  "pull-request": GitPullRequest,
  reasoning: Brain,
  refresh: RefreshCw,
  rename: Pencil,
  repeat: Repeat,
  repo: GitBranch,
  research: Telescope,
  retry: RotateCcw,
  review: Eye,
  run: PlayCircle,
  save: Save,
  screenshot: Scan,
  search: Search,
  send: Send,
  settings: Settings,
  share: Share2,
  shield: ShieldCheck,
  "shield-alert": ShieldAlert,
  shortcuts: Keyboard,
  sidebar: PanelLeft,
  "sidebar-toggle": PanelLeft,
  sigma: Sigma,
  "sign-out": LogOut,
  skills: ScrollText,
  slash: Slash,
  star: Star,
  stop: Square,
  success: CheckCircle2,
  sun: Sun,
  tablet: Tablet,
  target: Target,
  terminal: Terminal,
  test: ListChecks,
  "text-search": TextSearch,
  thought: Brain,
  "thumbs-down": ThumbsDown,
  "thumbs-up": ThumbsUp,
  timer: Timer,
  trash: Trash2,
  tree: FolderKanban,
  type: Type,
  unarchive: ArchiveRestore,
  undo: Undo2,
  unfold: UnfoldVertical,
  unlock: LockOpen,
  unpin: PinOff,
  upload: Upload,
  verified: BadgeCheck,
  video: Video,
  voice: AudioLines,
  warning: TriangleAlert,
  workflow: Workflow,
  wrench: Wrench,
};

/** Resolve any string icon key (used by Code v2 `Glyph`) into the unified 1.5px icon set. */
export function iconByName(name: string): IconComponent {
  return BY_NAME[name] ?? Circle;
}
