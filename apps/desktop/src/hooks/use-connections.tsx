import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  ConnectionConfig,
  ConnectionInput,
  DatabaseSchema,
  SchemaTreeOptions,
} from "@/shared/types/connection";

interface ConnectionContextValue {
  connections: ConnectionConfig[];
  loading: boolean;
  /** Reload connections from the store. */
  refresh: () => Promise<void>;
  /** Create a new connection and refresh the list. */
  create: (input: ConnectionInput) => Promise<ConnectionConfig | null>;
  /** Update an existing connection and refresh the list. */
  update: (
    id: string,
    input: ConnectionInput,
  ) => Promise<ConnectionConfig | null>;
  /** Delete a connection and refresh the list. */
  remove: (id: string) => Promise<boolean>;
  /**
   * Hide a connection from `connections` without deleting it, so a delete can
   * wait for its Undo window. `remove` or `unhide` ends the wait.
   */
  hide: (id: string) => void;
  /** Show a hidden connection again (Undo of a pending delete). */
  unhide: (id: string) => void;
  /** Toggle favourite status and refresh the list. */
  toggleFavourite: (id: string) => Promise<void>;
  /** Test a connection. Returns true if successful, or an error string. */
  testConnection: (id: string) => Promise<{ ok: boolean; error?: string }>;
  /** Fetch schemas and tables for a connected database. */
  getSchemaTree: (
    id: string,
    options?: SchemaTreeOptions,
  ) => Promise<{ ok: boolean; data?: DatabaseSchema[]; error?: string }>;
}

const ConnectionContext = createContext<ConnectionContextValue | null>(null);

export function ConnectionProvider({
  children,
}: Readonly<{ children: ReactNode }>) {
  const [allConnections, setAllConnections] = useState<ConnectionConfig[]>([]);
  const [hiddenIds, setHiddenIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  const connections = useMemo(
    () => allConnections.filter((c) => !hiddenIds.includes(c.id)),
    [allConnections, hiddenIds],
  );

  // A delete waiting for its Undo window must still happen if the window
  // closes first, so the pending ids are deleted on unload.
  const hiddenIdsRef = useRef<string[]>([]);
  useEffect(
    function trackHiddenIds() {
      hiddenIdsRef.current = hiddenIds;
    },
    [hiddenIds],
  );
  useEffect(function deletePendingOnUnload() {
    function handleBeforeUnload() {
      for (const id of hiddenIdsRef.current) {
        void globalThis.window.connectionApi.delete(id);
      }
    }
    globalThis.window.addEventListener("beforeunload", handleBeforeUnload);
    return () =>
      globalThis.window.removeEventListener("beforeunload", handleBeforeUnload);
  }, []);

  const hide = useCallback((id: string) => {
    setHiddenIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
  }, []);

  const unhide = useCallback((id: string) => {
    setHiddenIds((prev) => prev.filter((hiddenId) => hiddenId !== id));
  }, []);

  const refresh = useCallback(async () => {
    const result = await globalThis.window.connectionApi.getAll();
    if (result.success && result.data) {
      setAllConnections(result.data);
    }
    setLoading(false);
  }, []);

  useEffect(
    function loadConnections() {
      refresh();
    },
    [refresh],
  );

  const create = useCallback(
    async (input: ConnectionInput): Promise<ConnectionConfig | null> => {
      const result = await globalThis.window.connectionApi.create(input);
      if (result.success && result.data) {
        await refresh();
        return result.data;
      }
      return null;
    },
    [refresh],
  );

  const update = useCallback(
    async (
      id: string,
      input: ConnectionInput,
    ): Promise<ConnectionConfig | null> => {
      const result = await globalThis.window.connectionApi.update(id, input);
      if (result.success && result.data) {
        await refresh();
        return result.data;
      }
      return null;
    },
    [refresh],
  );

  const remove = useCallback(
    async (id: string): Promise<boolean> => {
      const result = await globalThis.window.connectionApi.delete(id);
      if (result.success) await refresh();
      // On success the refreshed list no longer has it; on failure it shows again.
      unhide(id);
      return result.success;
    },
    [refresh, unhide],
  );

  const toggleFavourite = useCallback(
    async (id: string): Promise<void> => {
      await globalThis.window.connectionApi.toggleFavourite(id);
      await refresh();
    },
    [refresh],
  );

  const testConnection = useCallback(
    async (id: string): Promise<{ ok: boolean; error?: string }> => {
      const result = await globalThis.window.connectionApi.test(id);
      if (result.success) return { ok: true };
      return { ok: false, error: result.error };
    },
    [],
  );

  const getSchemaTree = useCallback(
    async (
      id: string,
      options?: SchemaTreeOptions,
    ): Promise<{ ok: boolean; data?: DatabaseSchema[]; error?: string }> => {
      const result = await globalThis.window.connectionApi.getSchemaTree(
        id,
        options,
      );
      if (result.success && result.data) return { ok: true, data: result.data };
      return { ok: false, error: result.error };
    },
    [],
  );

  const value = useMemo(
    () => ({
      connections,
      loading,
      refresh,
      create,
      update,
      remove,
      hide,
      unhide,
      toggleFavourite,
      testConnection,
      getSchemaTree,
    }),
    [
      connections,
      loading,
      refresh,
      create,
      update,
      remove,
      hide,
      unhide,
      toggleFavourite,
      testConnection,
      getSchemaTree,
    ],
  );

  return (
    <ConnectionContext.Provider value={value}>
      {children}
    </ConnectionContext.Provider>
  );
}

export function useConnections(): ConnectionContextValue {
  const ctx = useContext(ConnectionContext);
  if (!ctx)
    throw new Error("useConnections must be used within ConnectionProvider");
  return ctx;
}
