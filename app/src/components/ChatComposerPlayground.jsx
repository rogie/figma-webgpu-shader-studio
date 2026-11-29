import { useEffect, useRef, useState } from "react";
import defaultInput from "../assets/default-input.png";
import { fileToChatAttachment, providerSupportsChatVideo } from "../lib/chatAttachments.js";
import {
  CHAT_MODEL_GROUPS,
  CHAT_MODELS,
  DEFAULT_CHAT_MODEL,
  findChatModel,
  findSelectableChatModel,
} from "../lib/chatModels.js";
import {
  openAIReasoningEfforts,
  resolveOpenAIReasoningEffort,
} from "../../../supabase/functions/chat/openaiModels.mjs";
import ChatComposer from "./ChatComposer.jsx";
import "../chat.css";

const REFERENCE_IMAGE = { name: "reference.png", kind: "image", previewUrl: defaultInput };
const MIXED_ATTACHMENTS = [
  REFERENCE_IMAGE,
  { name: "motion-reference.mp4", kind: "video" },
  { name: "alternate-angle.png", kind: "image", previewUrl: defaultInput },
];
const GEMINI_MODEL = findChatModel("gemini");

const EXAMPLES = [
  { title: "Empty", description: "Ready for a new prompt." },
  {
    title: "Draft",
    description: "Text ready to send. Open the picker to change model or effort.",
    initialDraft: "Make the grain softer in the highlights.",
    initialEffort: "high",
  },
  {
    title: "Plan mode",
    description: "The plan toggle is selected and the prompt invites a plan.",
    initialMode: "plan",
  },
  {
    title: "Waiting for a response",
    description: "The prompt and model picker are disabled while the agent runs.",
    initiallyWorking: true,
  },
  {
    title: "One attachment",
    description: "An image reference in the context tray above the prompt.",
    initialDraft: "Match the texture in this reference.",
    initialAttachments: [REFERENCE_IMAGE],
  },
  {
    title: "Mixed attachments",
    description: "Image and video references with Gemini selected.",
    initialDraft: "Use these references for the motion and texture.",
    initialAttachments: MIXED_ATTACHMENTS,
    initialModel: GEMINI_MODEL,
  },
  {
    title: "Writing a plan",
    description: "Planning activity appears in the context tray.",
    initialMode: "plan",
    initiallyWorking: true,
  },
  {
    title: "Writing a plan with attachments",
    description: "References and planning activity share the context tray.",
    initialMode: "plan",
    initialAttachments: [REFERENCE_IMAGE],
    initiallyWorking: true,
  },
  {
    title: "API key required",
    description: "Connect provider appears above the prompt.",
    initiallyMissingKey: true,
  },
  {
    title: "Request error",
    description: "The request failed and the draft is ready to retry.",
    initialDraft: "Try the request again.",
    initialError: "The model request failed. Check your API key and try again.",
  },
  {
    title: "New activity",
    description: "View latest is available while scrolled away from a response.",
    initialActivity: "Writing main.ts…",
    initiallyWorking: true,
  },
  {
    title: "Deferred apply",
    description: "An edit is ready to apply after review.",
    initiallyPendingApply: true,
  },
  {
    title: "Plan ready",
    description: "The plan can be built or dismissed.",
    initialMode: "plan",
    initiallyPendingPlan: true,
  },
];

function ComposerExample({
  title,
  description,
  initialDraft = "",
  initialAttachments = [],
  initialModel = DEFAULT_CHAT_MODEL,
  initialEffort,
  initialMode = "agent",
  initiallyWorking = false,
  initiallyMissingKey = false,
  initiallyPendingApply = false,
  initiallyPendingPlan = false,
  initialError = "",
  initialActivity = "",
}) {
  const [draft, setDraft] = useState(initialDraft);
  const [attachments, setAttachments] = useState(initialAttachments);
  const [model, setModel] = useState(initialModel);
  const [effortByModel, setEffortByModel] = useState(() => ({ [initialModel.id]: initialEffort }));
  const [mode, setMode] = useState(initialMode);
  const [streaming, setStreaming] = useState(initiallyWorking);
  const [hasKey, setHasKey] = useState(!initiallyMissingKey);
  const [pendingApply, setPendingApply] = useState(initiallyPendingApply);
  const [pendingPlan, setPendingPlan] = useState(initiallyPendingPlan);
  const [planBuilding, setPlanBuilding] = useState(false);
  const [error, setError] = useState(initialError);
  const [latestActivity, setLatestActivity] = useState(initialActivity);
  const imageInputRef = useRef(null);
  const pendingAttachmentsRef = useRef(null);

  const videoSupported = providerSupportsChatVideo(model.provider);
  const canSend = hasKey && !streaming && Boolean(draft.trim() || attachments.length);
  const contextActivity = latestActivity ||
    (streaming && mode === "plan" && !planBuilding ? "Writing plan…" : "");

  useEffect(() => {
    const list = pendingAttachmentsRef.current;
    if (!list) return;
    const removeAttachment = (event) => {
      const index = Number(event.detail?.value);
      if (!Number.isInteger(index)) return;
      setAttachments((current) => current.filter((_, currentIndex) => currentIndex !== index));
    };
    list.addEventListener("remove", removeAttachment);
    return () => list.removeEventListener("remove", removeAttachment);
  }, [attachments.length]);

  const chooseModel = (value) => {
    const next = findSelectableChatModel(CHAT_MODELS, value);
    if (!next) return;
    setModel(next);
    setError("");
    if (!providerSupportsChatVideo(next.provider)) {
      setAttachments((current) => current.filter((attachment) => attachment.kind !== "video"));
    }
  };

  const chooseAttachments = async (event) => {
    const files = Array.from(event.target.files);
    event.target.value = "";
    try {
      const next = await Promise.all(files.map((file) =>
        fileToChatAttachment(file, videoSupported && file.type.startsWith("video/") ? "video" : "image")
      ));
      setAttachments((current) => [...current, ...next]);
    } catch (error) {
      setError(error.message);
    }
  };

  const send = () => {
    if (!canSend) return;
    setDraft("");
    setAttachments([]);
    setError("");
    setStreaming(true);
  };

  const stop = () => {
    setStreaming(false);
    setPlanBuilding(false);
    setLatestActivity("");
  };

  return (
    <article className="streaming-code-playground-example chat-composer-playground-example">
      <header>
        <h2>{title}</h2>
        <p>{description}</p>
      </header>
      <div className="chat-composer-playground-stage">
        <ChatComposer
          attachments={attachments}
          pendingAttachmentsRef={pendingAttachmentsRef}
          error={error}
          pendingApply={pendingApply}
          pendingPlan={pendingPlan}
          planBuilding={planBuilding}
          contextActivity={contextActivity}
          onOpenSettings={() => setHasKey(true)}
          applyPendingUpdate={() => setPendingApply(false)}
          buildPendingPlan={() => {
            setPlanBuilding(true);
            setStreaming(true);
          }}
          dismissPendingPlan={() => setPendingPlan(false)}
          onJumpToLatest={latestActivity ? () => setLatestActivity("") : undefined}
          canSend={canSend}
          draft={draft}
          hasKey={hasKey}
          imageInputRef={imageInputRef}
          mode={mode}
          model={model}
          modelGroups={CHAT_MODEL_GROUPS}
          effort={model.provider === "openai"
            ? resolveOpenAIReasoningEffort(model.id, effortByModel[model.id])
            : undefined}
          effortOptions={openAIReasoningEfforts(model.provider === "openai" ? model.id : "")}
          onAttachmentChosen={chooseAttachments}
          onDictationError={setError}
          onEffortChange={(effort) => setEffortByModel((current) => ({ ...current, [model.id]: effort }))}
          onModelChange={chooseModel}
          onSend={send}
          onStop={stop}
          setDraft={setDraft}
          setMode={setMode}
          streaming={streaming}
          dictationScope={title}
          videoSupported={videoSupported}
        />
      </div>
    </article>
  );
}

export default function ChatComposerPlayground() {
  return (
    <>
      <div className="streaming-code-playground-heading">
        <p>Try the composer with sample data. Sending a prompt or connecting a provider is simulated.</p>
      </div>
      <section className="shader-viewer-chat streaming-code-playground-panel">
        <div className="code-chat">
          <div className="streaming-code-playground-grid chat-composer-playground-grid">
            {EXAMPLES.map((example) => <ComposerExample key={example.title} {...example} />)}
          </div>
        </div>
      </section>
    </>
  );
}
