import { isPlanMode, splitAssistantContent } from "../lib/chatApply.js";
import { isPlanDocument, planDocumentSubject } from "../lib/chatPlans.js";
import { ANON_YOU_LABEL } from "../lib/shaderLibrary.js";
import MarkdownProse from "./MarkdownProse.jsx";
import PastedText from "./PastedText.jsx";
import PlanMarkdownBlock from "./PlanMarkdownBlock.jsx";
import StreamingCodeBlock from "./StreamingCodeBlock.jsx";
import UndoIcon from "./UndoIcon.jsx";
import UserAvatar from "./UserAvatar.jsx";

function assistantPhaseLabel(message) {
  switch (message?.phase) {
    case "thinking":
      return "Thinking…";
    case "responding":
      return "Responding…";
    case "planning":
      return "Writing plan…";
    case "writing":
      return "Writing module…";
    case "validating":
      return "Validating module…";
    case "repairing":
      return "Fixing syntax…";
    case "applying":
      return "Applying changes…";
    default:
      return "Waiting for provider…";
  }
}

export default function ChatMessage({
  message,
  currentSource,
  userName = ANON_YOU_LABEL,
  userAvatarUrl,
  onUndoApply,
}) {
  if (message.role === "user") {
    const messageAttachments =
      message.attachments ||
      (message.attachment ? [message.attachment] : []);
    const attachmentPreviews =
      message.attachmentPreviews ||
      (message.attachmentPreview ? [message.attachmentPreview] : []);
    return (
      <fig-chat-message from="user">
        {message.content && (
          <div className="chat-prose chat-prose-plain">
            {message.content}
          </div>
        )}
        {(message.pastes || []).map((paste, pasteIndex) => (
          <PastedText
            key={`${paste.language}:${pasteIndex}`}
            text={paste.text}
            language={paste.language}
            label={paste.label}
            nested={paste.nested}
          />
        ))}
        {messageAttachments.length > 0 && (
          <fig-attachments aria-label="Message attachments">
            {messageAttachments.map((messageAttachment, attachmentIndex) => {
              const preview = attachmentPreviews[attachmentIndex];
              return (
                <fig-attachment
                  key={`${messageAttachment.name}:${attachmentIndex}`}
                  src={
                    messageAttachment.kind === "image" && preview
                      ? preview
                      : undefined
                  }
                  name={messageAttachment.name || "Attachment"}
                  value={String(attachmentIndex)}
                  removable="false"
                  data-kind={messageAttachment.kind}
                  data-preview={preview || undefined}
                  dangerouslySetInnerHTML={{ __html: "" }}
                />
              );
            })}
          </fig-attachments>
        )}
        <UserAvatar
          name={userName}
          tooltip={userName}
          src={userAvatarUrl}
          isYou
        />
      </fig-chat-message>
    );
  }
  if (
    isPlanMode(message.mode) &&
    !message.planInterrupted &&
    isPlanDocument(message.content, {
      allowIncomplete: Boolean(message.pending),
    })
  ) {
    const subject = planDocumentSubject(message.content);
    return (
      <fig-chat-message from="agent">
        <PlanMarkdownBlock
          source={message.content}
          pending={Boolean(message.pending)}
          applied={Boolean(message.planApplied)}
        />
        {!message.pending && !message.planApplied && (
          <div className="chat-prose">
            {subject
              ? `The plan for ${subject} is complete.`
              : "The plan is complete."}{" "}
            Review it and hit Build plan when you’re ready, or tell me
            what you’d like changed.
          </div>
        )}
      </fig-chat-message>
    );
  }
  if (isPlanMode(message.mode)) {
    return (
      <fig-chat-message from="agent">
        {message.planInterrupted && <div className="chat-prose">Plan interrupted.</div>}
        {message.content ? (
          <MarkdownProse className="chat-prose">
            {message.content}
          </MarkdownProse>
        ) : (
          message.pending && (
            <fig-shimmer aria-label={assistantPhaseLabel(message)}>
              <span>{assistantPhaseLabel(message)}</span>
            </fig-shimmer>
          )
        )}
      </fig-chat-message>
    );
  }
  const { prose, source, incomplete } = splitAssistantContent(
    message.content
  );
  const applied = Boolean(
    !incomplete &&
    (message.applied ||
      (!message.pending && source && source === currentSource))
  );
  return (
    <fig-chat-message from="agent">
      {prose && (
        <MarkdownProse className="chat-prose">{prose}</MarkdownProse>
      )}
      <StreamingCodeBlock
        source={source}
        pending={Boolean(message.pending)}
        applied={applied}
        incomplete={incomplete}
      />
      {(applied || (message.pending && !source)) && (
        <div className="chat-code-note">
          {applied ? (
            <span>Updated module applied to editor.</span>
          ) : (
            <fig-shimmer aria-label={assistantPhaseLabel(message)}>
              <span>{assistantPhaseLabel(message)}</span>
            </fig-shimmer>
          )}
          {onUndoApply && applied && (
            <fig-tooltip text="Undo apply">
              <fig-button
                type="button"
                variant="ghost"
                icon="true"
                size="small"
                aria-label="Undo apply"
                onClick={onUndoApply}
              >
                <UndoIcon />
              </fig-button>
            </fig-tooltip>
          )}
        </div>
      )}
    </fig-chat-message>
  );
}
