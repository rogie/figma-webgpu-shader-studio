import { useEffect, useRef, useState } from "react";
import { portalToFigOverlay } from "../lib/figOverlay.js";
import { useAuth } from "../contexts/AuthContext.jsx";
import UserAvatar from "./UserAvatar.jsx";
import {
  getProviderKeys,
  setProviderKeys,
  subscribeProviderKeys,
} from "../lib/providerKeys.js";
import { useFigMenuChange } from "../hooks/useFigMenuChange.js";
import {
  isFigmaConnected,
  subscribeFigmaConnection,
} from "../lib/figmaConnection.js";
import { FIGMA_LIBRARY_UI_ENABLED } from "../lib/figmaLibraryUi.js";
import {
  beginFigmaOAuth,
  disconnectFigma,
  testFigmaConnection,
} from "../services/figmaShaders.js";
import {
  getProfile,
  isProfileHandleAvailable,
  saveProfile,
} from "../services/shaders.js";
import {
  normalizeProfileHandle,
  profileHandleError,
} from "../lib/profileHandles.js";
import {
  readPreviewPixelRatioMode,
  subscribePreviewPixelRatioMode,
  writePreviewPixelRatioMode,
} from "../runtime/dpi.js";
import {
  canvasColorFromControlEvent,
  readExperimentalAudio,
  subscribeExperimentalAudio,
  writeExperimentalAudio,
} from "../lib/layoutStorage.js";
function accountDisplayName(user) {
  return (
    user?.user_metadata?.user_name ||
    user?.user_metadata?.preferred_username ||
    user?.user_metadata?.full_name ||
    user?.user_metadata?.name ||
    ""
  );
}

function controlValue(event) {
  const detail = event.detail;
  return detail && typeof detail === "object" && "value" in detail
    ? detail.value
    : (detail ?? event.target.value);
}

export default function AccountMenu({
  open,
  onOpenChange,
  theme,
  onThemeChange,
  canvasColor,
  onCanvasColorChange,
  settingsOpen = false,
  onSettingsOpenChange,
  onProfileChange,
  onViewProfile,
  onNotice,
  position = "bottom right",
  layout = "compact",
}) {
  const {
    user,
    loading,
    providers,
    mcpConfigured,
    signInWithFigma,
    signInWithGitHub,
    signOut,
  } = useAuth();
  const canSignIn = Boolean(providers?.figma || providers?.github);
  const providerName = providers?.figma && providers?.github ? "Figma or GitHub" : providers?.figma ? "Figma" : "GitHub";
  const authPopupRef = useRef(null);
  const settingsDialogRef = useRef(null);
  const settingsAnchorRef = useRef(null);
  const accountMenuRef = useFigMenuChange((value) => {
    if (value === "settings") openSettings();
    else if (value === "profile") onViewProfile?.();
    else if (value === "sign-out") logout();
    else if (value === "login") onOpenChange(true);
  });
  const themeControlRef = useRef(null);
  const pixelRatioControlRef = useRef(null);
  const canvasColorControlRef = useRef(null);
  const [sending, setSending] = useState(
    /** @type {"" | "figma" | "github"} */ ("")
  );
  const [error, setError] = useState("");
  const [savedProviderKeys, setSavedProviderKeys] = useState(getProviderKeys);
  const [providerKeyEdits, setProviderKeyEdits] = useState({});
  const [pixelRatioMode, setPixelRatioMode] = useState(
    readPreviewPixelRatioMode
  );
  const [experimentalAudio, setExperimentalAudio] = useState(
    readExperimentalAudio
  );
  const [figmaConnected, setFigmaConnected] = useState(
    () => isFigmaConnected()
  );
  const [figmaTestState, setFigmaTestState] = useState(
    /** @type {"idle" | "testing" | "ok" | "error"} */ ("idle")
  );
  const [figmaTestMessage, setFigmaTestMessage] = useState("");
  const figmaActionRef = useRef(0);
  const [displayName, setDisplayName] = useState(() =>
    accountDisplayName(user)
  );
  const [handle, setHandle] = useState("");
  const [savedProfile, setSavedProfile] = useState(null);
  const [handleChecking, setHandleChecking] = useState(false);
  const handleCheckRef = useRef(0);
  const [handleAvailable, setHandleAvailable] = useState(null);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [settingsSaved, setSettingsSaved] = useState(false);
  const [settingsError, setSettingsError] = useState("");

  const changedProviderKeys = Object.fromEntries(
    Object.entries(providerKeyEdits).filter(
      ([provider, key]) => key.trim() !== savedProviderKeys[provider].trim()
    )
  );
  const providerKeysChanged = Object.keys(changedProviderKeys).length > 0;
  const profileName = displayName.trim();
  const shouldSaveProfile = Boolean(
    user && profileName && !profileHandleError(handle) && handleAvailable !== false &&
    (profileName !== savedProfile?.display_name || handle !== savedProfile?.handle)
  );

  const editProviderKey = (provider, value) => {
    setSettingsSaved(false);
    setProviderKeyEdits((edits) => ({ ...edits, [provider]: value }));
  };

  const setSettingsOpen = (next) => {
    onSettingsOpenChange?.(next);
  };

  const openSettings = () => {
    // fig-menu closes on select in the same turn. Wait a frame so the menu
    // popover's light-dismiss does not immediately hide Settings.
    requestAnimationFrame(() => setSettingsOpen(true));
  };

  useEffect(() => {
    return subscribeProviderKeys(() => {
      setSavedProviderKeys(getProviderKeys());
    });
  }, []);

  useEffect(
    () => subscribePreviewPixelRatioMode(setPixelRatioMode),
    []
  );

  useEffect(
    () => subscribeExperimentalAudio(setExperimentalAudio),
    []
  );

  useEffect(() => {
    if (!FIGMA_LIBRARY_UI_ENABLED) return undefined;
    return subscribeFigmaConnection(() => {
      setFigmaConnected(isFigmaConnected());
    });
  }, []);

  useEffect(() => {
    handleCheckRef.current += 1;
    setHandleChecking(false);
    setSavedProfile(null);
    if (!user) {
      setDisplayName("");
      setHandle("");
      setHandleAvailable(null);
      return;
    }
    let cancelled = false;
    setDisplayName(accountDisplayName(user));
    setHandle("");
    setHandleAvailable(null);
    getProfile(user.id)
      .then((profile) => {
        if (!cancelled && profile?.display_name) {
          setSavedProfile(profile);
          setDisplayName(profile.display_name);
          setHandle(profile.handle || "");
          setHandleAvailable(profile.handle ? true : null);
        }
      })
      .catch((profileError) => {
        if (!cancelled) {
          onNotice?.(profileError.message || String(profileError), {
            error: true,
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [onNotice, user]);

  useEffect(() => {
    const popup = authPopupRef.current;
    if (!popup) return;
    if (open) {
      popup.anchor = settingsAnchorRef.current;
      popup.open = true;
    } else {
      popup.open = false;
    }
  }, [open]);

  useEffect(() => {
    const popup = settingsDialogRef.current;
    if (!popup) return;
    const syncDismissal = (event) => {
      if (event.target === popup && event.detail.state === "closed") {
        onSettingsOpenChange?.(false);
      }
    };
    popup.addEventListener("fig-popup-lifecycle", syncDismissal);
    if (settingsOpen) {
      popup.anchor = settingsAnchorRef.current;
      popup.open = true;
    } else {
      popup.open = false;
    }
    return () => popup.removeEventListener("fig-popup-lifecycle", syncDismissal);
  }, [settingsOpen, onSettingsOpenChange]);

  useEffect(() => {
    const control = themeControlRef.current;
    if (!control) return;
    const updateTheme = (event) => {
      const value = controlValue(event);
      if (value === "system" || value === "light" || value === "dark") {
        onThemeChange(value);
      }
    };
    control.addEventListener("input", updateTheme);
    control.addEventListener("change", updateTheme);
    return () => {
      control.removeEventListener("input", updateTheme);
      control.removeEventListener("change", updateTheme);
    };
  }, [onThemeChange]);

  useEffect(() => {
    const control = pixelRatioControlRef.current;
    if (!control) return;
    const updatePixelRatio = (event) => {
      const value = controlValue(event);
      writePreviewPixelRatioMode(value);
    };
    control.addEventListener("input", updatePixelRatio);
    return () => control.removeEventListener("input", updatePixelRatio);
  }, []);

  useEffect(() => {
    const control = canvasColorControlRef.current;
    if (!control) return;
    const updateCanvasColor = (event) => {
      onCanvasColorChange?.(canvasColorFromControlEvent(event, canvasColor));
    };
    control.addEventListener("input", updateCanvasColor);
    return () => control.removeEventListener("input", updateCanvasColor);
  }, [canvasColor, onCanvasColorChange]);

  const close = () => {
    onOpenChange(false);
    setError("");
  };

  const signIn = async (provider) => {
    setSending(provider);
    setError("");
    try {
      if (provider === "figma") await signInWithFigma();
      else await signInWithGitHub();
    } catch (authError) {
      setError(authError.message || String(authError));
      setSending("");
    }
  };

  const logout = async () => {
    try {
      await signOut();
    } catch (authError) {
      setError(authError.message || String(authError));
      onOpenChange(true);
    }
  };

  const saveSettings = async () => {
    setSettingsSaving(true);
    if (shouldSaveProfile) setSettingsError("");
    let savedKeys = false;
    try {
      if (!user || providerKeysChanged) {
        setProviderKeys(changedProviderKeys);
        setProviderKeyEdits({});
        savedKeys = providerKeysChanged;
      }
      if (shouldSaveProfile) {
        const profile = await saveProfile(user.id, {
          displayName: profileName,
          handle,
        });
        setSavedProfile(profile);
        setDisplayName(profile.display_name);
        setHandle(profile.handle);
        onProfileChange?.(profile.display_name, profile);
      }
      setSettingsSaved(true);
      window.setTimeout(() => setSettingsSaved(false), 2000);
    } catch (saveError) {
      const error = saveError.message || String(saveError);
      const message = savedKeys ? `API keys saved on this device. ${error}` : error;
      if (saveError.code === "23505") setSettingsError(message);
      else onNotice?.(message, { error: true });
    } finally {
      setSettingsSaving(false);
    }
  };

  const checkHandleAvailability = async () => {
    const checkId = ++handleCheckRef.current;
    const validationError = profileHandleError(handle);
    if (validationError) {
      setHandleAvailable(false);
      setSettingsError(validationError);
      return;
    }
    setHandleChecking(true);
    setSettingsError("");
    try {
      const available = await isProfileHandleAvailable(handle, user?.id);
      if (checkId !== handleCheckRef.current) return;
      setHandleAvailable(available);
      if (!available) setSettingsError("That handle is already taken.");
    } catch (availabilityError) {
      if (checkId !== handleCheckRef.current) return;
      setHandleAvailable(null);
      onNotice?.(
        availabilityError.message || String(availabilityError),
        { error: true },
      );
    } finally {
      if (checkId === handleCheckRef.current) setHandleChecking(false);
    }
  };

  const connectFigma = async () => {
    const actionId = ++figmaActionRef.current;
    setFigmaTestState("testing");
    setFigmaTestMessage("");
    try {
      await beginFigmaOAuth();
    } catch (oauthError) {
      if (actionId !== figmaActionRef.current) return;
      setFigmaTestState("error");
      setFigmaTestMessage(oauthError.message || String(oauthError));
    }
  };

  const testFigma = async () => {
    const actionId = ++figmaActionRef.current;
    setFigmaTestState("testing");
    setFigmaTestMessage("");
    try {
      await testFigmaConnection();
      if (actionId !== figmaActionRef.current) return;
      setFigmaTestState("ok");
      setFigmaTestMessage("Figma MCP connection verified.");
    } catch (testError) {
      if (actionId !== figmaActionRef.current) return;
      setFigmaTestState("error");
      setFigmaTestMessage(testError.message || String(testError));
    }
  };

  const removeFigmaConnection = async () => {
    const actionId = ++figmaActionRef.current;
    setFigmaTestState("testing");
    try {
      await disconnectFigma();
      if (actionId !== figmaActionRef.current) return;
      setFigmaTestState("idle");
      setFigmaTestMessage("Figma disconnected.");
    } catch (disconnectError) {
      if (actionId !== figmaActionRef.current) return;
      setFigmaTestState("error");
      setFigmaTestMessage(disconnectError.message || String(disconnectError));
    }
  };

  const accountName =
    displayName ||
    accountDisplayName(user) ||
    user?.email ||
    "Account";
  const showAccountAvatar = !(
    layout === "bar" ||
    (layout !== "rail" && !user)
  );

  return (
    <>
      {layout === "bar" && !user && (
        <div className="app-nav-account">
          <fig-button
            type="button"
            variant="ghost"
            disabled={loading || !canSignIn ? "" : undefined}
            onClick={() => onOpenChange(true)}
          >
            Sign in
          </fig-button>
        </div>
      )}
      <fig-menu ref={accountMenuRef} position={position}>
        {layout === "bar" && user ? (
          <fig-button
            ref={settingsAnchorRef}
            class="account-profile-button"
            fig-menu-trigger=""
            type="button"
            variant="ghost"
            size="large"
            pill=""
            aria-label={accountName}
          >
            <fig-avatar
              slot="prepend"
              class="account-avatar"
              src={user.user_metadata?.avatar_url || user.user_metadata?.picture || ""}
              name={accountName}
            />
            <fig-truncate>{accountName}</fig-truncate>
          </fig-button>
        ) : (
          <fig-tooltip text={user ? user.email || "Account" : "Settings"}>
            <fig-button
              ref={settingsAnchorRef}
              class={showAccountAvatar ? "user-avatar-button" : undefined}
              fig-menu-trigger=""
              variant="ghost"
              size={layout === "rail" ? "large" : undefined}
              icon="true"
              aria-label={user ? "Account" : "Settings"}
              disabled={!user && loading ? "" : undefined}
            >
              {showAccountAvatar ? (
                <UserAvatar
                  src={
                    user?.user_metadata?.avatar_url ||
                    user?.user_metadata?.picture ||
                    ""
                  }
                  name={accountName}
                  size={layout === "rail" ? "2rem" : undefined}
                />
              ) : (
                <fig-icon name="settings" />
              )}
            </fig-button>
          </fig-tooltip>
        )}
        {user ? (
          <>
            <fig-menu-item value="profile">View profile</fig-menu-item>
            <fig-menu-item value="settings">Settings</fig-menu-item>
            <fig-menu-item value="sign-out">Sign out</fig-menu-item>
          </>
        ) : (
          <>
            <fig-menu-item value="settings">Settings</fig-menu-item>
            <fig-menu-item
              value="login"
              disabled={!canSignIn ? "" : undefined}
            >
              Sign in
            </fig-menu-item>
          </>
        )}
      </fig-menu>

      {portalToFigOverlay(
        <>
      <dialog
        is="fig-popup"
        ref={authPopupRef}
        class="auth-popup"
        position={position}
        offset="8 0"
        variant="popover"
        theme="menu"
        popover="manual"
        closedby="any"
        onClose={() => onOpenChange(false)}
        onCancel={close}
      >
        <fig-header>
          <h3>Sign in</h3>
        </fig-header>
        <fig-content>
          <p>{canSignIn ? `Use a ${providerName} account with a verified @figma.com email.` : "Sign-in is unavailable in this environment."}</p>
          {error && <p className="form-message error">{error}</p>}
        </fig-content>
        <fig-footer borderless="">
          {providers?.figma && <fig-button
            type="button"
            variant="primary"
            disabled={sending ? "" : undefined}
            onClick={() => {
              signIn("figma").catch(() => {});
            }}
          >
            {sending === "figma" ? "Connecting…" : "Sign in with Figma"}
          </fig-button>}
          {providers?.github && <fig-button
            type="button"
            variant="secondary"
            disabled={sending ? "" : undefined}
            onClick={() => {
              signIn("github").catch(() => {});
            }}
          >
            {sending === "github" ? "Connecting…" : "Sign in with GitHub"}
          </fig-button>}
        </fig-footer>
      </dialog>
      <dialog
        is="fig-popup"
        ref={settingsDialogRef}
        class="settings-popup"
        position={position}
        offset="8 0"
        variant="popover"
        popover="manual"
        closedby="any"
      >
        <fig-header>
          <h3>Settings</h3>
        </fig-header>
        <fig-content>
          <fig-group name="App" collapsible="" open="">
            <fig-field direction="horizontal">
              <label>Theme</label>
              <fig-segmented-control
                ref={themeControlRef}
                full=""
                sizing="equal"
                value={theme}
              >
                <fig-segment
                  value="system"
                  selected={theme === "system"}
                >
                  System
                </fig-segment>
                <fig-segment
                  value="light"
                  selected={theme === "light"}
                >
                  Light
                </fig-segment>
                <fig-segment
                  value="dark"
                  selected={theme === "dark"}
                >
                  Dark
                </fig-segment>
              </fig-segmented-control>
            </fig-field>
            <fig-field direction="horizontal">
              <label>Pixel ratio</label>
              <fig-segmented-control
                ref={pixelRatioControlRef}
                full=""
                sizing="equal"
                value={pixelRatioMode}
                aria-label="Preview pixel ratio"
              >
                <fig-segment
                  value="1x"
                  selected={pixelRatioMode === "1x"}
                >
                  Standard 1×
                </fig-segment>
                <fig-segment
                  value="2x"
                  selected={pixelRatioMode === "2x"}
                >
                  High-res 2×
                </fig-segment>
              </fig-segmented-control>
            </fig-field>
            <fig-field direction="horizontal">
              <label>Canvas color</label>
              <fig-input-color
                ref={canvasColorControlRef}
                full=""
                value={canvasColor}
                alpha="true"
                aria-label="Canvas color"
                dangerouslySetInnerHTML={{ __html: "" }}
              />
            </fig-field>
          </fig-group>

          <fig-group name="Experimental" collapsible="">
            <fig-field direction="horizontal">
              <label>Audio</label>
              <fig-switch
                checked={experimentalAudio}
                label="Not available in Figma."
                onInput={(event) => {
                  const next = Boolean(event.target.checked);
                  setExperimentalAudio(next);
                  writeExperimentalAudio(next);
                }}
                dangerouslySetInnerHTML={{ __html: "" }}
              />
            </fig-field>
          </fig-group>

          {user && (
            <fig-group name="User details" collapsible="" open="">
              <fig-field direction="horizontal">
                <label>Display name</label>
                <fig-input-text
                  value={displayName}
                  maxlength="80"
                  full=""
                  required=""
                  onInput={(event) => setDisplayName(event.target.value)}
                  dangerouslySetInnerHTML={{ __html: "" }}
                />
              </fig-field>
              <fig-field direction="horizontal">
                <label>Handle</label>
                <fig-input-text
                  value={handle}
                  maxlength="30"
                  placeholder="@handle"
                  full=""
                  required=""
                  onInput={(event) => {
                    handleCheckRef.current += 1;
                    setHandleChecking(false);
                    setHandle(normalizeProfileHandle(event.target.value));
                    setHandleAvailable(null);
                    setSettingsError("");
                  }}
                  onBlur={() => {
                    checkHandleAvailability().catch(() => {});
                  }}
                  dangerouslySetInnerHTML={{ __html: "" }}
                />
              </fig-field>
              <fig-field direction="horizontal">
                <label>Email</label>
                <fig-input-text
                  type="email"
                  value={user.email || ""}
                  readonly=""
                  full=""
                  dangerouslySetInnerHTML={{ __html: "" }}
                />
              </fig-field>
            </fig-group>
          )}

          <fig-group name="AI API keys" collapsible="" open="">
            <p>
              Keys are saved on this device. Shader Studio forwards your key to
              the provider when looking up models or sending a chat request.
            </p>
            <fig-field>
              <label>OpenAI</label>
              <fig-input-text
                type="password"
                full=""
                value={providerKeyEdits.openai ?? savedProviderKeys.openai}
                placeholder="sk-…"
                autocomplete="off"
                onInput={(event) => editProviderKey("openai", event.target.value)}
                dangerouslySetInnerHTML={{ __html: "" }}
              />
            </fig-field>
            <fig-field>
              <label>Anthropic</label>
              <fig-input-text
                type="password"
                full=""
                value={providerKeyEdits.anthropic ?? savedProviderKeys.anthropic}
                placeholder="sk-ant-…"
                autocomplete="off"
                onInput={(event) => editProviderKey("anthropic", event.target.value)}
                dangerouslySetInnerHTML={{ __html: "" }}
              />
            </fig-field>
            <fig-field>
              <label>Gemini</label>
              <fig-input-text
                type="password"
                full=""
                value={providerKeyEdits.gemini ?? savedProviderKeys.gemini}
                placeholder="AIza…"
                autocomplete="off"
                onInput={(event) => editProviderKey("gemini", event.target.value)}
                dangerouslySetInnerHTML={{ __html: "" }}
              />
            </fig-field>
            <fig-field>
              <label>Grok</label>
              <fig-input-text
                type="password"
                full=""
                value={providerKeyEdits.grok ?? savedProviderKeys.grok}
                placeholder="xai-…"
                autocomplete="off"
                onInput={(event) => editProviderKey("grok", event.target.value)}
                dangerouslySetInnerHTML={{ __html: "" }}
              />
            </fig-field>
          </fig-group>

          {FIGMA_LIBRARY_UI_ENABLED && user && (mcpConfigured || figmaConnected) && (
            <fig-group name="Figma MCP" collapsible="" open="">
              <p>
                Connect with OAuth to browse and import your Figma shader effects
                and fills.
              </p>
              <fig-footer borderless="">
                {figmaConnected ? (
                  <>
                    <fig-button
                      type="button"
                      variant="secondary"
                      disabled={figmaTestState === "testing" ? "" : undefined}
                      onClick={() => {
                        testFigma().catch(() => {});
                      }}
                    >
                      {figmaTestState === "testing"
                        ? "Checking…"
                        : "Check connection"}
                    </fig-button>
                    <fig-button
                      type="button"
                      variant="destructiveSecondary"
                      disabled={figmaTestState === "testing" ? "" : undefined}
                      onClick={removeFigmaConnection}
                    >
                      Disconnect
                    </fig-button>
                  </>
                ) : (
                  <fig-button
                    type="button"
                    variant="primary"
                    disabled={figmaTestState === "testing" ? "" : undefined}
                    onClick={() => {
                      connectFigma().catch(() => {});
                    }}
                  >
                    {figmaTestState === "testing"
                      ? "Connecting…"
                      : "Connect to Figma"}
                  </fig-button>
                )}
              </fig-footer>
              {figmaTestMessage && (
                <p
                  className={
                    figmaTestState === "error"
                      ? "form-message error"
                      : "form-message"
                  }
                >
                  {figmaTestMessage}
                </p>
              )}
            </fig-group>
          )}
          {settingsError && (
            <p className="form-message error">{settingsError}</p>
          )}
        </fig-content>
        <fig-footer>
          <fig-button
            type="button"
            variant="primary"
            disabled={
              settingsSaving || (user && !shouldSaveProfile && !providerKeysChanged)
                ? ""
                : undefined
            }
            onClick={saveSettings}
          >
            {settingsSaving ? "Saving…" : settingsSaved ? "Saved" : "Save"}
          </fig-button>
        </fig-footer>
      </dialog>
        </>
      )}
    </>
  );
}
