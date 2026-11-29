import { useCallback, useEffect, useRef, useState } from "react";
import ChatMessage from "./ChatMessage.jsx";
import "./fig-object-stack.js";
import "./fig-object-stack.css";

const SAMPLE_THREADS = [
  {
    id: "soften-grain",
    title: "Soften grain in the highlights",
    messages: [
      { role: "user", content: "Make the grain softer in the highlights. Keep the darker areas textured." },
      {
        role: "assistant",
        content: "I’ll taper the grain as luminance rises. That keeps the same noise pattern in the shadows and reduces its amplitude on bright pixels.",
      },
      { role: "user", content: "Keep a little texture in white areas too. I don’t want them to look flat." },
      {
        role: "assistant",
        applied: true,
        content: [
          "<summary>Softened highlight grain.</summary>",
          "<description>Grain fades through the upper mids and keeps 30% of its strength in white areas. The Grain slider still controls the overall amount.</description>",
          "```typescript",
          "export const highlightGrain = /* wgsl */ `",
          "fn grainWeight(color: vec3f) -> f32 {",
          "  let luminance = dot(color, vec3f(0.2126, 0.7152, 0.0722));",
          "  let highlights = smoothstep(0.55, 0.95, luminance);",
          "  return mix(1.0, 0.3, highlights);",
          "}",
          "`;",
          "```",
        ].join("\n"),
      },
    ],
  },
  {
    id: "loop-cloth",
    title: "Plan a seamless cloth loop",
    messages: [
      { role: "user", content: "Plan a seamless six-second loop for the cloth shader. Keep the weave and colors as they are." },
      {
        role: "assistant",
        mode: "plan",
        content: [
          "# Plan for a seamless cloth loop",
          "",
          "## Motion",
          "Drive the existing waves with a shared six-second phase. Use whole harmonics so each layer returns to its starting position and speed at the loop boundary.",
          "",
          "## Verify",
          "- Compare the preview at 0 and 6 seconds.",
          "- Scrub across the seam and look for a jump in motion.",
          "- Check that the weave and palette match the current shader.",
        ].join("\n"),
        planApplied: true,
      },
      { role: "user", content: "Build that. Leave the loop duration at six seconds by default." },
      { role: "assistant", phase: "thinking", pending: true, content: "" },
    ],
  },
  {
    id: "steady-dither",
    title: "Stabilize the dither pattern",
    messages: [
      {
        role: "user",
        content: "The dither crawls when I resize the preview. I think this is the lookup that causes it:",
        pastes: [{
          label: "Current dither lookup",
          language: "wgsl",
          text: "let cell = vec2u(floor(uv * resolution));\nlet threshold = bayer4[cell.y % 4u][cell.x % 4u];",
        }],
      },
      {
        role: "assistant",
        content: "That lookup ties the grid to the preview’s pixel dimensions. I’ll use source-image pixels for the Bayer cells so the pattern stays in place when the preview scales.",
      },
      { role: "user", content: "Keep the 4 × 4 pattern and leave the color steps alone." },
      {
        role: "assistant",
        phase: "writing",
        pending: true,
        content: [
          "```typescript",
          "export const dither = /* wgsl */ `",
          "fn bayerCell(uv: vec2f, sourceSize: vec2u) -> vec2u {",
          "  let pixel = vec2u(floor(uv * vec2f(sourceSize)));",
          "  return pixel % vec2u(4u);",
          "}",
        ].join("\n"),
      },
    ],
  },
  {
    id: "contain-glow",
    title: "Keep glow inside the silhouette",
    messages: [
      { role: "user", content: "The glow spills into transparent pixels. Can you keep it inside the shape?" },
      {
        role: "assistant",
        content: "I’ll let the blur sample the surrounding color, then mask the glow with the original alpha. The soft edge should stay visible inside the silhouette.",
      },
      { role: "user", content: "Check the semitransparent edges too. They need to look right over a dark background." },
      { role: "assistant", phase: "validating", pending: true, content: "" },
    ],
  },
  {
    id: "lock-halftone",
    title: "Keep halftone dots consistent on export",
    messages: [
      { role: "user", content: "My dots look smaller in the 2× export than in the preview. Why?" },
      {
        role: "assistant",
        content: "The dot diameter is measured in output pixels. At 2×, the export has twice as many pixels across the same artwork, so each dot takes up half the space it did in the preview.",
      },
      { role: "user", content: "How should I fix it if the dot size should stay the same on the canvas?" },
      {
        role: "assistant",
        content: "Measure the pattern in canvas units and convert to pixels for each output size. For a 6-unit dot, check that the 1× export uses 6 pixels and the 2× export uses 12.",
      },
    ],
  },
  {
    id: "soften-ripple",
    title: "Reduce flicker in fast ripples",
    messages: [
      { role: "user", content: "The tiny rings flicker when I turn up the ripple speed. Keep the larger rings sharp." },
      {
        role: "assistant",
        content: "The smallest rings are narrower than a pixel near the center. I’ll smooth their edges based on how quickly the ring phase changes across adjacent pixels.",
      },
      {
        role: "assistant",
        content: [
          "<summary>Added antialiasing for fine ripples.</summary>",
          "<description>Fine rings get softer edges where they would otherwise flicker. The larger rings keep their shape.</description>",
          "```typescript",
          "export const rippleCoverage = /* wgsl */ `",
          "fn ringCoverage(distanceToRing: f32, thickness: f32) -> f32 {",
          "  let edge = max(fwidth(distanceToRing), 0.0001);",
          "  return 1.0 - smoothstep(thickness - edge, thickness + edge, distanceToRing);",
          "}",
          "`;",
          "```",
        ].join("\n"),
      },
    ],
  },
];

const STACK_SETTINGS = [
  { name: "maxVisible", label: "Max visible", min: 1, max: SAMPLE_THREADS.length, initial: 4 },
  { name: "scaleStep", label: "Scale step", min: 0, max: 100, initial: 3, units: "%" },
  { name: "fadeStep", label: "Fade step", min: 0, max: 100, initial: 10, units: "%" },
];

function StackSetting({ setting, value, onChange }) {
  const controlRef = useRef(null);
  const { name, label, initial, min, max, units } = setting;

  useEffect(() => {
    const control = controlRef.current;
    const update = (event) => {
      if (event.target !== control) return;
      const next = Number(event.detail ?? control.value);
      if (Number.isFinite(next)) onChange(name, next);
    };
    control.addEventListener("input", update);
    control.addEventListener("change", update);
    return () => {
      control.removeEventListener("input", update);
      control.removeEventListener("change", update);
    };
  }, [name, onChange]);

  return (
    <fig-property>
      <label slot="label" id={`thread-stack-${name}`}>{label}</label>
      <fig-slider
        ref={controlRef}
        slot="input"
        aria-labelledby={`thread-stack-${name}`}
        value={value}
        default={initial}
        min={min}
        max={max}
        step="1"
        units={units}
        full=""
        dangerouslySetInnerHTML={{ __html: "" }}
      />
    </fig-property>
  );
}

function AgentThread({ thread, onPage, collapsed }) {
  const titleId = `agent-thread-${thread.id}`;

  return (
    <fig-ai-thread class="shader-viewer-chat" role="article" aria-labelledby={titleId}>
      <fig-header borderless={collapsed ? "" : undefined}>
        <h3 id={titleId}>{thread.title}</h3>
        {onPage && (
          <fig-stack class="agent-thread-pagination" direction="horizontal" gap="0" role="group" aria-label="Thread navigation">
            {[["previous", "Previous thread"], ["next", "Next thread"]].map(([direction, label]) => (
              <fig-button
                key={direction}
                type="button"
                variant="ghost"
                icon=""
                aria-label={label}
                data-thread-page={direction}
                onClick={() => onPage(direction)}
              >
                <fig-icon name="chevron" size="medium" aria-hidden="true" />
              </fig-button>
            ))}
          </fig-stack>
        )}
      </fig-header>
      <fig-content class="code-chat chat-messages fig-overflow-fade" tabIndex={0} aria-label="Chat messages" hidden={collapsed ? "" : undefined}>
        {thread.messages.map((message, index) => (
          <ChatMessage key={index} message={message} />
        ))}
      </fig-content>
    </fig-ai-thread>
  );
}

export default function ChatThreadsPlayground() {
  return (
    <div className="agent-chat-threads agent-thread-grid">
      {SAMPLE_THREADS.map((thread) => <AgentThread key={thread.id} thread={thread} />)}
    </div>
  );
}

export function ChatThreadStackPlayground() {
  const stackRef = useRef(null);
  const [collapsed, setCollapsed] = useState(true);
  const [animated, setAnimated] = useState(true);
  const [settings, setSettings] = useState(() => Object.fromEntries(
    STACK_SETTINGS.map(({ name, initial }) => [name, initial])
  ));
  const updateSetting = useCallback((name, value) => {
    setSettings((current) => current[name] === value ? current : { ...current, [name]: value });
  }, []);
  const pageThread = (direction) => {
    const thread = stackRef.current[direction]();
    thread?.querySelector(`[data-thread-page="${direction}"]`)?.focus({ preventScroll: true });
  };

  return (
    <div className="agent-thread-stack-playground">
      <aside className="agent-thread-stack-panel" aria-labelledby="thread-stack-settings-title">
        <fig-header>
          <h2 id="thread-stack-settings-title">Stack settings</h2>
        </fig-header>
        <fig-content>
          {STACK_SETTINGS.map((setting) => (
            <StackSetting key={setting.name} setting={setting} value={settings[setting.name]} onChange={updateSetting} />
          ))}
          <fig-property>
            <label slot="label" htmlFor="thread-stack-collapsed">Collapsed content</label>
            <fig-switch
              slot="input"
              checked={collapsed ? "" : undefined}
              onInput={(event) => setCollapsed(event.currentTarget.checked)}
            >
              <input id="thread-stack-collapsed" type="checkbox" aria-controls="agent-chat-thread-stack" />
            </fig-switch>
          </fig-property>
          <fig-property>
            <label slot="label" htmlFor="thread-stack-animated">Animated</label>
            <fig-switch
              slot="input"
              checked={animated ? "" : undefined}
              onInput={(event) => setAnimated(event.currentTarget.checked)}
            >
              <input id="thread-stack-animated" type="checkbox" aria-controls="agent-chat-thread-stack" />
            </fig-switch>
          </fig-property>
        </fig-content>
      </aside>
      <fig-object-stack
        ref={stackRef}
        id="agent-chat-thread-stack"
        class="agent-chat-threads"
        scale-step={settings.scaleStep / 100}
        fade-step={settings.fadeStep / 100}
        max-visible={settings.maxVisible}
        animated={animated ? "" : undefined}
        data-content-collapsed={collapsed ? "" : undefined}
      >
        {SAMPLE_THREADS.map((thread) => (
          <AgentThread key={thread.id} thread={thread} onPage={pageThread} collapsed={collapsed} />
        ))}
      </fig-object-stack>
    </div>
  );
}
