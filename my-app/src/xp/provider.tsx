import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useCallback,
  type PropsWithChildren,
} from "react";
import { AppState } from "react-native";
import { useSessions } from "../sessions/provider";
import { createProductionXPRepository } from "./sqlite/native";
import { XPController, initialXPView, type XPView } from "./controller";
import { levelProgress } from "./level";
const Context = createContext<
  | (XPView & {
      activate: () => Promise<void>;
      retry: () => Promise<void>;
      inspect: (id: string) => Promise<void>;
      release: (id: string) => void;
      progress: ReturnType<typeof levelProgress> | null;
    })
  | null
>(null);
export function XPProvider({ children }: PropsWithChildren) {
  const { data, error, subscribeCompleted } = useSessions();
  const hydration = error ? "error" : data ? "ready" : "pending";
  const controller = useRef<XPController | null>(null);
  const [view, setView] = useState(initialXPView);
  useEffect(() => {
    const current = new XPController(createProductionXPRepository(), setView);
    controller.current = current;
    void current.start();
    const unsubscribe = subscribeCompleted((id) => {
      void current.completed(id);
    });
    let previous = AppState.currentState;
    const sub = AppState.addEventListener("change", (next) => {
      if (previous !== "active" && next === "active") void current.foreground();
      previous = next;
    });
    return () => {
      unsubscribe();
      sub.remove();
      controller.current = null;
      void current.stop().catch(() => {
        /* No publication after disposal; later mount reopens durable state. */
      });
    };
  }, [subscribeCompleted]);
  useEffect(() => {
    void controller.current?.setHydration(hydration);
  }, [hydration]);
  const activate = useCallback(async () => {
    await controller.current?.activate();
  }, []);
  const retry = useCallback(async () => {
    await controller.current?.retry();
  }, []);
  const inspect = useCallback(async (id: string) => {
    await controller.current?.inspect(id);
  }, []);
  const release = useCallback((id: string) => {
    controller.current?.release(id);
  }, []);
  return (
    <Context.Provider
      value={{
        ...view,
        activate,
        retry,
        inspect,
        release,
        progress: view.summary ? levelProgress(view.summary.totalXP) : null,
      }}
    >
      {children}
    </Context.Provider>
  );
}
export function useXP() {
  const value = useContext(Context);
  if (!value) throw Error("XPProvider required");
  return value;
}
