import {
  Settings,
  Group,
  Community,
  ViewGrid,
  ArrowLeft,
  Search,
  RefreshDouble,
  Plus,
  EditPencil,
  Link,
  Lock,
  Crown,
  Play,
  Pause,
  SoundMin,
  SoundLow,
  SoundHigh,
  SoundOff,
  Flash,
  FlashOff,
  LayoutRight,
  Maximize,
  Check,
  NavArrowLeft,
  NavArrowRight,
  NavArrowUp,
  NavArrowDown,
  MoreHoriz,
  Filter,
  EyeClosed,
  Tower,
  UserCrown,
  Reply,
  Copy,
  Send,
  Pin,
  BellOff,
  ArrowUpRight,
  WarningCircle,
  Emoji,
  EmojiBall,
  EmojiBlinkLeft,
  EmojiBlinkRight,
  EmojiLookDown,
  EmojiLookLeft,
  EmojiLookRight,
  EmojiLookUp,
  EmojiPuzzled,
  EmojiQuite,
  EmojiReally,
  EmojiSad,
  EmojiSatisfied,
  EmojiSingLeft,
  EmojiSingLeftNote,
  EmojiSingRight,
  EmojiSingRightNote,
  EmojiSurprise,
  EmojiSurpriseAlt,
  EmojiTalkingAngry,
  EmojiTalkingHappy,
  EmojiThinkLeft,
  EmojiThinkRight,
} from "iconoir-react";

// Package source and license: iconoir-react 7.12.1, Iconoir v7.12.1 (MIT).
// Keep semantic app names here so all placements share the same upstream asset.
const icons = {
  settings: [Settings, "settings"],
  accounts: [Group, "group"],
  community: [Community, "community"],
  grid: [ViewGrid, "view-grid"],
  "view-grid": [ViewGrid, "view-grid"],
  back: [ArrowLeft, "arrow-left"],
  search: [Search, "search"],
  refresh: [RefreshDouble, "refresh-double"],
  plus: [Plus, "plus"],
  edit: [EditPencil, "edit-pencil"],
  link: [Link, "link"],
  lock: [Lock, "lock"],
  crown: [Crown, "crown"],
  play: [Play, "play"],
  pause: [Pause, "pause"],
  "sound-min": [SoundMin, "sound-min"],
  "sound-low": [SoundLow, "sound-low"],
  "sound-high": [SoundHigh, "sound-high"],
  "sound-off": [SoundOff, "sound-off"],
  volume: [SoundHigh, "sound-high"],
  muted: [SoundOff, "sound-off"],
  latency: [Flash, "flash"],
  flash: [Flash, "flash"],
  "flash-off": [FlashOff, "flash-off"],
  cinema: [LayoutRight, "layout-right"],
  expand: [Maximize, "maximize"],
  check: [Check, "check"],
  chevron: [NavArrowRight, "nav-arrow-right"],
  "chevron-left": [NavArrowLeft, "nav-arrow-left"],
  "chevron-right": [NavArrowRight, "nav-arrow-right"],
  "chevron-up": [NavArrowUp, "nav-arrow-up"],
  "chevron-down": [NavArrowDown, "nav-arrow-down"],
  more: [MoreHoriz, "more-horiz"],
  filter: [Filter, "filter"],
  hidden: [EyeClosed, "eye-closed"],
  moderator: [Tower, "tower"],
  streamer: [UserCrown, "user-crown"],
  reply: [Reply, "reply"],
  copy: [Copy, "copy"],
  send: [Send, "send"],
  pin: [Pin, "pin"],
  "bell-off": [BellOff, "bell-off"],
  "external-link": [ArrowUpRight, "arrow-up-right"],
  warning: [WarningCircle, "warning-circle"],
  smile: [Emoji, "emoji"],
  emoji: [Emoji, "emoji"],
  "emoji-ball": [EmojiBall, "emoji-ball"],
  "emoji-blink-left": [EmojiBlinkLeft, "emoji-blink-left"],
  "emoji-blink-right": [EmojiBlinkRight, "emoji-blink-right"],
  "emoji-look-down": [EmojiLookDown, "emoji-look-down"],
  "emoji-look-left": [EmojiLookLeft, "emoji-look-left"],
  "emoji-look-right": [EmojiLookRight, "emoji-look-right"],
  "emoji-look-up": [EmojiLookUp, "emoji-look-up"],
  "emoji-puzzled": [EmojiPuzzled, "emoji-puzzled"],
  "emoji-quite": [EmojiQuite, "emoji-quite"],
  "emoji-really": [EmojiReally, "emoji-really"],
  "emoji-sad": [EmojiSad, "emoji-sad"],
  "emoji-satisfied": [EmojiSatisfied, "emoji-satisfied"],
  "emoji-sing-left": [EmojiSingLeft, "emoji-sing-left"],
  "emoji-sing-left-note": [EmojiSingLeftNote, "emoji-sing-left-note"],
  "emoji-sing-right": [EmojiSingRight, "emoji-sing-right"],
  "emoji-sing-right-note": [EmojiSingRightNote, "emoji-sing-right-note"],
  "emoji-surprise": [EmojiSurprise, "emoji-surprise"],
  "emoji-surprise-alt": [EmojiSurpriseAlt, "emoji-surprise-alt"],
  "emoji-talking-angry": [EmojiTalkingAngry, "emoji-talking-angry"],
  "emoji-talking-happy": [EmojiTalkingHappy, "emoji-talking-happy"],
  "emoji-think-left": [EmojiThinkLeft, "emoji-think-left"],
  "emoji-think-right": [EmojiThinkRight, "emoji-think-right"],
};

export default function RoundhouseIcon({ kind = "grid", size = 20, ...props }) {
  // These three window-control drawings are intentionally retained unchanged.
  const windowPath = {
    minus: <path d="M5 12h14" />,
    square: <rect x="4" y="4" width="16" height="16" rx="1" />,
    close: <path d="m6 6 12 12M6 18 18 6" />,
  }[kind];
  if (windowPath)
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        {...props}
        data-icon={kind}
        data-icon-source="roundhouse"
      >
        {windowPath}
      </svg>
    );
  const [Component, name] = icons[kind] || icons.grid;
  return (
    <Component
      width={size}
      height={size}
      strokeWidth={1.5}
      aria-hidden="true"
      {...props}
      data-icon={name}
      data-icon-source="iconoir"
    />
  );
}
