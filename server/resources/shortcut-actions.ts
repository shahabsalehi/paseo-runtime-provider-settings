// Namespaced IDs from OMP's app and TUI keymaps. The terminal, not Paseo, supplies default chords.
function actions(prefix: string, names: string) {
  return names.split(/\s+/).map((name) => prefix + name);
}

export const ompActions = [
  ...actions("app.", `interrupt clear exit suspend display.reset thinking.cycle thinking.toggle model.cycleForward model.cycleBackward
    model.select model.selectTemporary tools.expand tools.toggleVisibility ask.hide ask.note approval.approve editor.external local.open
    message.followUp retry message.dequeue btw.inject btw.fold clipboard.pasteImage clipboard.pasteTextRaw clipboard.copyLine clipboard.copyPrompt
    transcript.pageUp transcript.pageDown transcript.halfPageUp transcript.halfPageDown transcript.previousPrompt transcript.nextPrompt
    transcript.search transcript.selectLeft transcript.selectRight transcript.selectUp transcript.selectDown transcript.selectLineStart
    transcript.selectLineEnd transcript.clearSelection transcript.copySelection transcript.lineUp transcript.lineDown transcript.top transcript.bottom
    session.new session.tree session.fork session.resume agents.hub session.observe session.togglePath session.toggleSort session.rename
    session.delete session.deleteNoninvasive session.pin session.unpin session.family tree.previousBranch tree.nextBranch tree.graph
    plan.toggle history.search links.hint stt.pushToTalk stt.toggle live.toggle`),
  ...actions("tui.editor.", `selectAll cursorUp cursorDown cursorLeft cursorRight cursorWordLeft cursorWordRight cursorLineStart cursorLineEnd
    jumpForward jumpBackward pageUp pageDown deleteCharBackward deleteCharForward deleteWordBackward deleteWordForward deleteToLineStart
    deleteToLineEnd yank yankPop undo redo spellingSuggestions`),
  ...actions("tui.input.", "newLine submit tab copy"),
  ...actions("tui.select.", "up down pageUp pageDown confirm cancel"),
];

export const piActions = [
  ...actions("tui.editor.", `cursorUp cursorDown historyPrevious historyNext cursorLeft cursorRight cursorWordLeft cursorWordRight cursorLineStart
    cursorLineEnd jumpForward jumpBackward pageUp pageDown deleteCharBackward deleteCharForward deleteWordBackward deleteWordForward
    deleteToLineStart deleteToLineEnd yank yankPop undo`),
  ...actions("tui.input.", "newLine submit tab copy"),
  ...actions("tui.select.", "up down pageUp pageDown confirm cancel"),
  ...actions("tui.altScreen.", `pageUp pageDown halfPageUp halfPageDown lineUp lineDown previousPrompt nextPrompt search searchNext
    searchPrevious searchClose top bottom`),
  ...actions("app.", `interrupt clear exit suspend editor.external clipboard.pasteImage session.new session.tree session.fork session.resume
    session.togglePath session.toggleSort session.toggleNamedFilter session.rename session.delete session.deleteNoninvasive model.select
    model.cycleForward model.cycleBackward models.save thinking.cycle thinking.save thinking.toggle tools.expand message.copy message.followUp
    message.dequeue tree.foldOrUp tree.unfoldOrDown tree.editLabel tree.toggleLabelTimestamp tree.filter.default tree.filter.noTools
    tree.filter.userOnly tree.filter.labeledOnly tree.filter.all tree.filter.cycleForward tree.filter.cycleBackward models.enableAll
    models.clearAll models.toggleProvider models.reorderUp models.reorderDown`),
];

const select = actions("select:", "next previous pageUp pageDown first last accept cancel");
const paneScroll = actions("pane:", "scrollUp scrollDown pageUp pageDown top bottom");
const above = actions("abovePrompt:", "next previous press leave");
const history = actions("history:", "search previous next");
const scroll = actions("scroll:", "pageUp pageDown fullPageUp fullPageDown top bottom");

export const claudeActions: Record<string, string[]> = {
  Chat: [...actions("chat:", `submit newline externalEditor cancel clearInput clearScreen killAgents cycleMode modelPicker increaseEffort
    decreaseEffort fastMode thinkingToggle workflowKeywordToggle queueSubmit sendNow undo stash imagePaste`), ...history,
    "voice:pushToTalk", "abovePrompt:toggle", "abovePrompt:focus"],
  Global: [...actions("app:", "interrupt exit redraw toggleTodos toggleTranscript openArtifact"), ...history, "pane:next", "pane:previous"],
  Autocomplete: actions("autocomplete:", "accept dismiss previous next"),
  Settings: [...actions("settings:", "search periodDay periodWeek sortByTokens retry fixUsage"), "select:accept", "confirm:no"],
  Confirmation: actions("confirm:", "yes no previous next nextField previousField toggle cycleMode"),
  Tabs: ["tabs:next", "tabs:previous"],
  PermissionPrompt: actions("permissionPrompt:", "reportUnwanted allowBlocked allowBlockedOnce"),
  Help: ["help:dismiss"],
  Transcript: ["transcript:toggleShowAll", "transcript:exit"],
  HistorySearch: actions("historySearch:", "next accept cancel execute cycleScope"),
  Task: ["task:background"],
  ThemePicker: ["theme:toggleSyntaxHighlighting", "theme:editCustom"],
  Attachments: actions("attachments:", "next previous remove exit"),
  Footer: actions("footer:", "next previous up down openSelected clearSelection close dismiss"),
  MessageSelector: select,
  DiffDialog: [...actions("diff:", "dismiss previousSource nextSource previousFile nextFile back"), ...scroll],
  DiffPanel: actions("app:", "toggleReplTab cycleDiffBase diffFileListUp diffFileListDown toggleDiffNoiseFilter toggleDiffPreSession"),
  ModelPicker: actions("modelPicker:", "decreaseEffort increaseEffort thisSessionOnly"),
  EffortSlider: actions("effortSlider:", "decreaseEffort increaseEffort toggleUltracode thisSessionOnly"),
  Select: select,
  Plugin: actions("plugin:", "toggle install favorite"),
  AbovePrompt: [...above, ...paneScroll],
  AbovePromptInput: above,
  AbovePromptSelect: [...above, "abovePrompt:highlightNext", "abovePrompt:highlightPrevious"],
  Pane: [...paneScroll, "pane:grow", "pane:shrink", "pane:close"],
  PaneField: ["pane:close", ...above],
  Agents: actions("agents:", "switchView togglePin find rename previousGroup nextGroup"),
  Scroll: [...scroll, ...actions("scroll:", "lineUp lineDown halfPageUp halfPageDown"),
    ...actions("selection:", "copy clear extendLeft extendRight extendUp extendDown extendLineStart extendLineEnd openLink")],
};

export function actionLabel(id: string) {
  const name = id.replace(/^(app\.|tui\.|\w+:)/, "").replaceAll(".", " · ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return name.charAt(0).toUpperCase() + name.slice(1);
}
