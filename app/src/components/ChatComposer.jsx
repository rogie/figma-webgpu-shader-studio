import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useChatDictation } from "../hooks/useChatDictation.js";
import { formatChatError } from "../lib/chatApply.js";
import ChatDictationControls, { DictateIcon } from "./ChatDictationControls.jsx";
import ChatModelPicker from "./ChatModelPicker.jsx";
import PlanIcon from "./PlanIcon.jsx";
import PlanReadyAction from "./PlanReadyAction.jsx";
import SendIcon from "./SendIcon.jsx";
import StopIcon from "./StopIcon.jsx";

const TOOLTIP_DELAY_MS = 500;

function insertDictation(draft, start, end, transcript) {
  const before = draft.slice(0, start);
  const after = draft.slice(end);
  const leading = before && !/\s$|[(\[{]$/.test(before) && !/^[,.!?;:]/.test(transcript) ? " " : "";
  const trailing = after && !/^[\s,.!?;:)\]}]/.test(after) ? " " : "";
  return {
    value: before + leading + transcript + trailing + after,
    caret: start + leading.length + transcript.length,
  };
}

const ChatPrompt = memo(function ChatPrompt({
  canSend,
  draft,
  hasKey,
  imageInputRef,
  mode,
  model,
  modelGroups,
  effort,
  effortOptions,
  onAttachmentChosen,
  onDictationError,
  onEffortChange,
  onModelChange,
  onPromptPaste,
  onSend,
  onStop,
  setDraft,
  setMode,
  streaming,
  dictationScope,
  hidden,
  videoSupported,
}) {
  const promptRef = useRef(null);
  const inputRef = useRef(null);
  const stopDictationButtonRef = useRef(null);
  const dictationInsertion = useRef(null);
  const dictationCaret = useRef(null);
  const wasDictating = useRef(false);
  const dictation = useChatDictation({
    enabled: !hidden && !streaming,
    scope: dictationScope,
    onError: onDictationError,
  });
  const dictating = dictation.phase !== "idle";
  const actionButtonRef = useRef(null);
  const actionTooltipTimerRef = useRef(0);
  const [showActionTooltip, setShowActionTooltip] = useState(false);
  const hideActionTooltip = useCallback(() => {
    window.clearTimeout(actionTooltipTimerRef.current);
    actionTooltipTimerRef.current = 0;
    setShowActionTooltip(false);
  }, []);
  const showActionTooltipDelayed = useCallback(() => {
    if (!streaming) return;
    window.clearTimeout(actionTooltipTimerRef.current);
    actionTooltipTimerRef.current = window.setTimeout(() => {
      actionTooltipTimerRef.current = 0;
      setShowActionTooltip(true);
    }, TOOLTIP_DELAY_MS);
  }, [streaming]);

  useEffect(() => {
    if (!streaming) {
      hideActionTooltip();
      return;
    }
    if (actionButtonRef.current?.matches(":hover, :focus")) {
      showActionTooltipDelayed();
    }
  }, [hideActionTooltip, showActionTooltipDelayed, streaming]);

  useEffect(
    () => () => window.clearTimeout(actionTooltipTimerRef.current),
    [],
  );

  useEffect(() => {
    const active = document.activeElement;
    if (dictating && !wasDictating.current) stopDictationButtonRef.current?.focus();
    if (!dictating && wasDictating.current) {
      if (!hidden && !streaming && (active === document.body || promptRef.current?.contains(active))) {
        const input = inputRef.current?.querySelector("textarea");
        input?.focus();
        if (dictationCaret.current !== null) {
          input?.setSelectionRange(dictationCaret.current, dictationCaret.current);
        }
      }
      dictationCaret.current = null;
      dictationInsertion.current = null;
    }
    wasDictating.current = dictating;
  }, [dictating, hidden, streaming]);

  const startDictation = () => {
    const input = inputRef.current?.querySelector("textarea");
    const hasCaret = input && document.activeElement === input;
    const start = hasCaret ? input.selectionStart : draft.length;
    const end = hasCaret ? input.selectionEnd : draft.length;
    dictationInsertion.current = { start, end };
    dictation.start((text) => {
      const insertion = insertDictation(draft, start, end, text);
      dictationCaret.current = insertion.caret;
      setDraft((current) =>
        current === draft
          ? insertion.value
          : insertDictation(current, current.length, current.length, text).value
      );
    });
  };

  const onKeyDown = (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (!dictating && hasKey) onSend();
    }
  };
  const insertion = dictationInsertion.current;
  const inputValue = insertion && dictation.transcript
    ? insertDictation(draft, insertion.start, insertion.end, dictation.transcript).value
    : draft;

  return (
    <>
      <fig-ai-prompt
        ref={promptRef}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !dictating) return;
          event.preventDefault();
          event.stopPropagation();
          dictation.stop();
        }}
      >
        <fig-input-text
          ref={inputRef}
          class="chat-input"
          multiline=""
          autoresize=""
          value={inputValue}
          placeholder={
            mode === "plan"
              ? "Describe what you want to plan…"
              : "Ask for changes..."
          }
          aria-label="Ask for changes"
          disabled={streaming ? "" : undefined}
          readonly={dictating ? "" : undefined}
          onInput={(event) => {
            if (!dictating) setDraft(event.target.value);
          }}
          onKeyDown={onKeyDown}
          onPaste={dictating || !hasKey ? undefined : onPromptPaste}
          dangerouslySetInnerHTML={{ __html: "" }}
        />
        <fig-footer>
          {dictating ? (
            <ChatDictationControls dictation={dictation} stopButtonRef={stopDictationButtonRef} />
          ) : (
            <>
              <fig-tooltip class="chat-attach-button" text="Attach media">
                <fig-button
                  type="button"
                  variant="ghost"
                  icon="true"
                  aria-label="Attach media"
                  disabled={streaming || !hasKey ? "" : undefined}
                  onClick={() => imageInputRef.current?.click()}
                >
                  <fig-icon name="add" />
                </fig-button>
              </fig-tooltip>
              <fig-stack direction="horizontal">
                <fig-tooltip text="Plan mode">
                  <fig-button
                    type="toggle"
                    variant="ghost"
                    icon="true"
                    selected={mode === "plan"}
                    aria-label={
                      mode === "plan" ? "Disable plan mode" : "Enable plan mode"
                    }
                    disabled={streaming ? "" : undefined}
                    onClick={() =>
                      setMode((current) =>
                        current === "plan" ? "agent" : "plan"
                      )
                    }
                  >
                    <PlanIcon />
                  </fig-button>
                </fig-tooltip>
                <ChatModelPicker
                  model={model}
                  modelGroups={modelGroups}
                  onModelChange={onModelChange}
                  efforts={effortOptions}
                  effort={effort}
                  onEffortChange={onEffortChange}
                  disabled={streaming || hidden}
                />
                <fig-tooltip text={dictation.supported ? "Dictate" : "Dictation unavailable in this browser"}>
                  <fig-button
                    type="button"
                    variant="ghost"
                    icon=""
                    pill=""
                    aria-label="Dictate"
                    disabled={streaming || !dictation.supported ? "" : undefined}
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={startDictation}
                  >
                    <DictateIcon />
                  </fig-button>
                </fig-tooltip>
                <fig-tooltip
                  text={streaming ? "Stop" : "Send"}
                  show={streaming && showActionTooltip ? "" : undefined}
                >
                  <fig-button
                    ref={actionButtonRef}
                    type="button"
                    variant={streaming ? "ghost" : "primary"}
                    icon="true"
                    pill={streaming ? undefined : ""}
                    aria-label={streaming ? "Stop" : "Send"}
                    disabled={!streaming && !canSend ? "" : undefined}
                    onClick={streaming ? onStop : onSend}
                    onPointerEnter={showActionTooltipDelayed}
                    onPointerLeave={hideActionTooltip}
                    onFocus={showActionTooltipDelayed}
                    onBlur={hideActionTooltip}
                  >
                    {streaming ? <StopIcon /> : <SendIcon />}
                  </fig-button>
                </fig-tooltip>
              </fig-stack>
            </>
          )}
        </fig-footer>
      </fig-ai-prompt>
      <input
        ref={imageInputRef}
        type="file"
        accept={videoSupported ? "image/*,video/*" : "image/*"}
        multiple
        hidden
        onChange={onAttachmentChosen}
      />
    </>
  );
});

export default function ChatComposer({
  attachments,
  pendingAttachmentsRef,
  canSend,
  error,
  hasKey,
  pendingApply,
  pendingPlan,
  planBuilding,
  contextActivity,
  onOpenSettings,
  applyPendingUpdate,
  buildPendingPlan,
  dismissPendingPlan,
  onJumpToLatest,
  children,
  ...promptProps
}) {
  return (
    <div className="chat-footer">
      {error && (
        <p className="chat-error" title={error}>
          {formatChatError(error, { provider: promptProps.model.provider })}
        </p>
      )}
      <div className="chat-composer">
        {(attachments.length > 0 ||
          !hasKey ||
          pendingApply ||
          pendingPlan ||
          contextActivity) && (
          <fig-ai-context key="context" aria-label="Prompt context">
            {attachments.length > 0 && (
              <fig-attachments ref={pendingAttachmentsRef}>
                {attachments.map((attachment, index) => (
                  <fig-attachment
                    key={`${attachment.name}:${attachment.size}:${index}`}
                    src={
                      attachment.kind === "image"
                        ? attachment.previewUrl
                        : undefined
                    }
                    name={attachment.name}
                    value={String(index)}
                    disabled={promptProps.streaming ? "" : undefined}
                    dangerouslySetInnerHTML={{ __html: "" }}
                  />
                ))}
              </fig-attachments>
            )}
            {!hasKey && (
              <hstack className="chat-context-action">
                <span>Connect provider</span>
                <fig-button
                  type="button"
                  variant="secondary"
                  onClick={onOpenSettings}
                >
                  Add API key
                </fig-button>
              </hstack>
            )}
            {pendingApply && (
              <hstack className="chat-context-action">
                <span>Generated main.ts wasn't applied</span>
                <fig-button
                  type="button"
                  variant="secondary"
                  onClick={applyPendingUpdate}
                >
                  Apply
                </fig-button>
              </hstack>
            )}
            {pendingPlan && !pendingApply && (
              <PlanReadyAction
                buildDisabled={!hasKey || planBuilding}
                building={planBuilding}
                onBuild={buildPendingPlan}
                onDismiss={dismissPendingPlan}
              />
            )}
            {contextActivity && (
              <div className="chat-latest-activity" aria-live="polite">
                <fig-shimmer>
                  <span>{contextActivity}</span>
                </fig-shimmer>
                {onJumpToLatest && (
                  <fig-button
                    type="button"
                    variant="secondary"
                    size="small"
                    onClick={onJumpToLatest}
                  >
                    View latest
                  </fig-button>
                )}
              </div>
            )}
          </fig-ai-context>
        )}
        <ChatPrompt key="prompt" {...promptProps} canSend={canSend} hasKey={hasKey} />
        {children}
      </div>
    </div>
  );
}
