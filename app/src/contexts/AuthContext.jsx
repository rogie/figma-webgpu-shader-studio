import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { setFigmaConnected } from "../lib/figmaConnection.js";
import { beginStudioOAuth, getStudioSession, signOutStudio } from "../services/identity.js";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);
  const [configuration, setConfiguration] = useState({ configured: false, providers: {}, mcpConfigured: false });
  const sessionRefresh = useRef(null);

  useEffect(() => {
    const refresh = () => {
      sessionRefresh.current?.abort();
      sessionRefresh.current = new AbortController();
      const { signal } = sessionRefresh.current;
      getStudioSession(signal).then((value) => {
        if (signal.aborted) return;
        setConfiguration({
          configured: value.configured !== false,
          providers: value.providers || { figma: value.configured !== false, github: value.configured !== false },
          mcpConfigured: value.mcpConfigured !== false,
        });
        setSession((current) => {
          if (!value.user) return null;
          return JSON.stringify(current) === JSON.stringify(value) ? current : value;
        });
        setFigmaConnected(value.figmaConnected);
      }).catch(() => {
        if (!signal.aborted) setFigmaConnected(false);
      }).finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      sessionRefresh.current?.abort();
      window.removeEventListener("focus", refresh);
    };
  }, []);

  const signInWithFigma = useCallback(() => beginStudioOAuth("figma"), []);
  const signInWithGitHub = useCallback(() => beginStudioOAuth("github"), []);

  const signOut = useCallback(async () => {
    await signOutStudio();
    sessionRefresh.current?.abort();
    setFigmaConnected(false);
    setSession(null);
  }, []);

  const value = useMemo(() => ({
    session,
    user: session?.user ?? null,
    loading,
    ...configuration,
    signInWithFigma,
    signInWithGitHub,
    signOut,
  }), [session, loading, configuration, signInWithFigma, signInWithGitHub, signOut]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside AuthProvider.");
  return value;
}
