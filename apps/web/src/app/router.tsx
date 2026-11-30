import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { createBrowserRouter, createRoutesFromElements, NavLink, Navigate, Outlet, Route, RouterProvider, useLocation, useNavigationType, useOutlet, useOutletContext } from "react-router-dom";
import { registerSW } from "virtual:pwa-register";

import { fetchAppVersion, fetchCurrentUser, type ApiRequestError, type AppVersionCommit, type AppVersionResponse } from "./api";
import { useAuthStore, type SessionUser } from "./auth-store";
import { RabbitMark } from "../components/RabbitMark";
import { LoginPage } from "../features/auth/LoginPage";
import { AiSettingsPage } from "../features/ai-settings/AiSettingsPage";
import { BookBuilderPage } from "../features/book-builder/BookBuilderPage";
import { BookPagesGallery, GalleryPageDestination } from "../features/book-pages/BookPagesGallery";
import { DownloadsPage, type DownloadsPageProps } from "../features/downloads/DownloadsPage";
import { ProfilePage } from "../features/profile/ProfilePage";
import { AiRequestsPage } from "../features/reader/AiRequestsPage";
import { ReaderPage } from "../features/reader/ReaderPage";
import { ResetPasswordPage } from "../features/auth/ResetPasswordPage";
import { SearchPage } from "../features/search/SearchPage";
import { ShelfPage } from "../features/shelf/ShelfPage";
import { UsersAdminPage } from "../features/users/UsersAdminPage";
import { ThemeProvider } from "./theme-provider";
import { confirmPendingNavigation } from "../hooks/useUnsavedChanges";
import { useBrowserOnline } from "../hooks/useBrowserOnline";

const queryClient = new QueryClient();
const routerBaseName = import.meta.env.BASE_URL.replace(/\/$/, "") || "/";
const routeTransitionDurationMs = 320;
const madridDateTimeFormatter = new Intl.DateTimeFormat("es-ES", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Europe/Madrid"
});

type RouteTransitionDirection = "back" | "forward";
type AnimatedOutletScreen = {
  direction: RouteTransitionDirection;
  key: string;
  node: React.ReactNode;
  phase: "enter" | "exit" | "idle";
};

type AppUpdateState = {
  errorMessage: string | null;
  hasPendingUpdate: boolean;
  info: AppVersionResponse | null;
  isChecking: boolean;
  isUpdating: boolean;
  updateSW: ((reloadPage?: boolean) => Promise<void>) | null;
};

function formatMadridDateTime(value: string) {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "Fecha no disponible";
  }

  return madridDateTimeFormatter.format(date);
}

function buildRouteTransitionKey(location: ReturnType<typeof useLocation>) {
  return `${location.pathname}${location.hash}`;
}

function RouteScene({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const navigationType = useNavigationType();
  const direction: RouteTransitionDirection = navigationType === "POP" ? "back" : "forward";

  return (
    <div className="route-scene" data-direction={direction} key={buildRouteTransitionKey(location)}>
      {children}
    </div>
  );
}

function AnimatedRouteOutlet() {
  const location = useLocation();
  const navigationType = useNavigationType();
  const outlet = useOutlet();
  const [screens, setScreens] = useState<Array<AnimatedOutletScreen>>(() => [{
    direction: "forward",
    key: buildRouteTransitionKey(location),
    node: outlet,
    phase: "idle"
  }]);

  useEffect(() => {
    const nextKey = buildRouteTransitionKey(location);
    const direction: RouteTransitionDirection = navigationType === "POP" ? "back" : "forward";

    setScreens((current) => {
      const activeScreen = current[current.length - 1];

      if (!activeScreen || activeScreen.key === nextKey) {
        return [{
          direction,
          key: nextKey,
          node: outlet,
          phase: activeScreen?.phase === "enter" ? "enter" : "idle"
        }];
      }

      return [
        {
          ...activeScreen,
          direction,
          phase: "exit"
        },
        {
          direction,
          key: nextKey,
          node: outlet,
          phase: "enter"
        }
      ];
    });

    const timeoutId = window.setTimeout(() => {
      setScreens((current) => {
        const activeScreen = current[current.length - 1];

        if (!activeScreen || activeScreen.key !== nextKey) {
          return current;
        }

        return [{ ...activeScreen, phase: "idle" }];
      });
    }, routeTransitionDurationMs);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [location.hash, location.key, location.pathname, location.search, navigationType, outlet]);

  return (
    <div className="route-transition-shell">
      {screens.map((screen) => (
        <div className="route-transition-screen" data-direction={screen.direction} data-phase={screen.phase} key={screen.key}>
          {screen.node}
        </div>
      ))}
    </div>
  );
}

function PublicOnlyRoute({ children }: { children: React.ReactNode }) {
  const accessToken = useAuthStore((state) => state.accessToken);
  const isHydrated = useAuthStore((state) => state.isHydrated);

  if (!isHydrated) {
    return null;
  }

  if (accessToken) {
    return <Navigate to="/" replace />;
  }

  return <RouteScene>{children}</RouteScene>;
}

function AdminOnlyRoute() {
  const user = useAuthStore((state) => state.user);

  if (!user) {
    return null;
  }

  if (user.role !== "ADMIN") {
    return <Navigate to="/" replace />;
  }

  return <Outlet />;
}

function ProfileIcon() {
  return (
    <svg aria-hidden="true" fill="none" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
      <path d="M12 12C14.7614 12 17 9.76142 17 7C17 4.23858 14.7614 2 12 2C9.23858 2 7 4.23858 7 7C7 9.76142 9.23858 12 12 12Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" />
      <path d="M20 21C20 17.6863 16.4183 15 12 15C7.58172 15 4 17.6863 4 21" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" />
    </svg>
  );
}

function VersionActivity() {
  const [isOpen, setIsOpen] = useState(false);
  const activityRef = useRef<HTMLSpanElement>(null);
  const versionLabel = `v${__APP_VERSION__}`;
  const branchLabel = __APP_BRANCH__ && __APP_BRANCH__ !== "main" ? __APP_BRANCH__ : "";
  const buildTimeLabel = formatMadridDateTime(__APP_BUILD_TIME__);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    function handlePointerDown(event: PointerEvent) {
      if (event.target instanceof Node && activityRef.current?.contains(event.target)) {
        return;
      }

      setIsOpen(false);
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setIsOpen(false);
      }
    }

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  return (
    <span className="version-activity" ref={activityRef}>
      <button
        aria-expanded={isOpen}
        aria-label={`Ver actividad de ${versionLabel}`}
        className="app-version"
        onClick={() => setIsOpen((current) => !current)}
        title={branchLabel ? `Ver actividad de ${versionLabel} en ${branchLabel}` : `Ver actividad de ${versionLabel}`}
        type="button"
      >
        {versionLabel}
      </button>
      <span className="build-time">Build: {buildTimeLabel}</span>

      {isOpen ? (
        <div className="version-activity-panel">
          <div className="version-activity-header">
            <strong>Actividad reciente</strong>
            {branchLabel ? <span>Rama {branchLabel}</span> : null}
          </div>
          {__APP_RECENT_COMMITS__.length > 0 ? (
            <ol className="commit-list">
              {__APP_RECENT_COMMITS__.map((commit) => (
                <li className="commit-list-item" key={commit.hash}>
                  <span className="commit-subject" title={commit.subject}>{commit.subject}</span>
                  <span className="commit-meta">
                    {commit.authorName} · {commit.shortHash} · {formatMadridDateTime(commit.authoredAt)}
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="commit-empty">No hay commits disponibles en este build.</p>
          )}
        </div>
      ) : null}
    </span>
  );
}

function formatCommitList(commits: AppVersionCommit[], options: { showMeta?: boolean } = {}) {
  const showMeta = options.showMeta ?? true;

  return commits.map((commit) => (
    <li className="commit-list-item" key={commit.hash}>
      <span className="commit-subject" title={commit.subject}>{commit.subject}</span>
      {showMeta ? (
        <span className="commit-meta">
          {commit.authorName} · {commit.shortHash} · {formatMadridDateTime(commit.authoredAt)}
        </span>
      ) : null}
    </li>
  ));
}

function AppUpdateGate() {
  const isOnline = useBrowserOnline();
  const [updateState, setUpdateState] = useState<AppUpdateState>({
    errorMessage: null,
    hasPendingUpdate: false,
    info: null,
    isChecking: false,
    isUpdating: false,
    updateSW: null
  });

  useEffect(() => {
    if (!__APP_COMMIT_HASH__) {
      return;
    }

    let isMounted = true;
    let updateWaiting = false;
    let updateSWRef: ((reloadPage?: boolean) => Promise<void>) | null = null;

    async function loadUpdateInfo() {
      if (!isMounted) {
        return;
      }

      setUpdateState((current) => ({
        ...current,
        errorMessage: null,
        hasPendingUpdate: true,
        isChecking: true,
        updateSW: updateSWRef
      }));

      try {
        const info = await fetchAppVersion(__APP_COMMIT_HASH__);

        if (!isMounted) {
          return;
        }

        setUpdateState((current) => ({
          ...current,
          errorMessage: null,
          hasPendingUpdate: true,
          info,
          isChecking: false,
          updateSW: updateSWRef
        }));
      } catch (error) {
        if (!isMounted) {
          return;
        }

        setUpdateState((current) => ({
          ...current,
          errorMessage: error instanceof Error ? error.message : "No se pudieron cargar los cambios de la actualización.",
          hasPendingUpdate: true,
          info: null,
          isChecking: false,
          updateSW: updateSWRef
        }));
      }
    }

    updateSWRef = registerSW({
      immediate: true,
      onNeedRefresh() {
        updateWaiting = true;
        setUpdateState((current) => ({ ...current, hasPendingUpdate: true, updateSW: updateSWRef }));
        void loadUpdateInfo();
      },
      onRegisteredSW(_swUrl, registration) {
        if (!registration) {
          return;
        }

        window.setInterval(() => {
          if (navigator.onLine) void registration.update().catch(() => undefined);
        }, 60 * 60 * 1000);
      }
    });

    function checkWaitingUpdate() {
      if (updateWaiting) void loadUpdateInfo();
    }

    window.addEventListener("online", checkWaitingUpdate);
    return () => {
      isMounted = false;
      window.removeEventListener("online", checkWaitingUpdate);
    };
  }, []);

  const hasMandatoryUpdate = isOnline && updateState.hasPendingUpdate && !updateState.isChecking
    && (!updateState.errorMessage || updateState.info !== null);

  if (!hasMandatoryUpdate) {
    return null;
  }

  const commits = updateState.info?.commits ?? [];
  const currentVersionLabel = `v${__APP_VERSION__}`;
  const nextVersionLabel = updateState.info?.hasUpdate === true ? `v${updateState.info.currentVersion}` : "la nueva versión descargada";

  async function handleUpdateClick() {
    if (!updateState.updateSW) {
      setUpdateState((current) => ({
        ...current,
        errorMessage: "La actualización aún no está lista. Inténtalo de nuevo en unos segundos."
      }));
      return;
    }

    setUpdateState((current) => ({ ...current, errorMessage: null, isUpdating: true }));

    try {
      await updateState.updateSW(true);
    } catch (error) {
      setUpdateState((current) => ({
        ...current,
        errorMessage: error instanceof Error ? error.message : "No se pudo aplicar la actualización.",
        isUpdating: false
      }));
    }
  }

  return (
    <div aria-labelledby="app-update-title" aria-modal="true" className="app-update-backdrop" role="dialog">
      <section className="app-update-modal">
        <p className="eyebrow">Actualización obligatoria</p>
        <h2 id="app-update-title">Nueva versión disponible</h2>
        <p className="app-update-copy">
          Para seguir usando El conejo lector necesitas actualizar de {currentVersionLabel} a {nextVersionLabel}.
        </p>

        {updateState.errorMessage ? (
          <p className="error-text" role="alert">{updateState.errorMessage}</p>
        ) : null}

        {updateState.isChecking ? (
          <p className="subdued">Recuperando comentarios de commit...</p>
        ) : (
          <div className="app-update-changes">
            <div className="version-activity-header">
              <strong>Cambios incluidos</strong>
              {updateState.info?.rangeFound === false ? <span>Últimos commits</span> : null}
            </div>
            {commits.length > 0 ? (
              <ol className="commit-list app-update-commit-list">
                {formatCommitList(commits, { showMeta: false })}
              </ol>
            ) : (
              <p className="commit-empty">No hay comentarios de commit disponibles para esta actualización.</p>
            )}
          </div>
        )}

        <div className="app-update-actions">
          <button className="primary-button" disabled={updateState.isChecking || updateState.isUpdating} onClick={handleUpdateClick} type="button">
            {updateState.isUpdating ? "Actualizando..." : "Actualizar ahora"}
          </button>
        </div>
      </section>
    </div>
  );
}

function ProfileMenu({ onLogout, user }: { onLogout: () => void; user: SessionUser }) {
  const [isOpen, setIsOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const displayName = user.displayName ?? user.username;
  const roleLabel = user.role === "ADMIN" ? "Administrador" : "Editor";

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }

    if (isOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [isOpen]);

  return (
    <div className="profile-menu" ref={menuRef}>
      <button
        aria-expanded={isOpen}
        aria-label="Abrir menú de perfil"
        className="profile-trigger"
        onClick={() => setIsOpen((current) => !current)}
        title="Perfil"
        type="button"
      >
        <ProfileIcon />
      </button>

      {isOpen ? (
        <div className="profile-panel">
          <div className="profile-panel-row">
            <strong>Nombre</strong>
            <span>{displayName}</span>
          </div>
          <div className="profile-panel-row">
            <strong>Correo</strong>
            <span>{user.email}</span>
          </div>
          <div className="profile-panel-row">
            <strong>Perfil</strong>
            <span>{roleLabel}</span>
          </div>
          <NavLink className="secondary-button profile-panel-action" onClick={() => setIsOpen(false)} to="/profile">
            Perfil
          </NavLink>
          <NavLink className="secondary-button profile-panel-action" onClick={() => setIsOpen(false)} to="/profile#password">
            Cambiar contraseña
          </NavLink>
          <NavLink className="secondary-button profile-panel-action" onClick={() => setIsOpen(false)} to="/ai-settings">
            Configuración IA
          </NavLink>
          <button className="danger-button" onClick={() => {
            setIsOpen(false);
            onLogout();
          }} type="button">
            Cerrar sesión
          </button>
        </div>
      ) : null}
    </div>
  );
}

function ProtectedShell() {
  const accessToken = useAuthStore((state) => state.accessToken);
  const isHydrated = useAuthStore((state) => state.isHydrated);
  const user = useAuthStore((state) => state.user);
  const offlineAccount = useAuthStore((state) => state.offlineAccount);
  const confirmUser = useAuthStore((state) => state.confirmUser);
  const clearSession = useAuthStore((state) => state.clearSession);
  const location = useLocation();
  const isOnline = useBrowserOnline();
  const [unreachable, setUnreachable] = useState(false);
  const [retry, setRetry] = useState(0);
  const needsValidation = useRef(false);

  useEffect(() => {
    if (!isOnline) {
      needsValidation.current = true;
      setUnreachable(true);
      return;
    }
    if (!accessToken || (user && !needsValidation.current)) return;

    const controller = new AbortController();
    let active = true;
    const timeout = window.setTimeout(() => {
      controller.abort();
      needsValidation.current = true;
      setUnreachable(true);
    }, 5000);
    fetchCurrentUser(accessToken, controller.signal)
      .then((response) => {
        if (!active || controller.signal.aborted || useAuthStore.getState().accessToken !== accessToken) return;
        needsValidation.current = false;
        confirmUser(accessToken, response.user);
        setUnreachable(false);
      })
      .catch((error: Partial<ApiRequestError> | null) => {
        if (!active || controller.signal.aborted || useAuthStore.getState().accessToken !== accessToken) return;
        if (error?.statusCode === 401 || error?.statusCode === 403) {
          clearSession();
        } else {
          needsValidation.current = true;
          setUnreachable(true);
        }
      })
      .finally(() => window.clearTimeout(timeout));
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, [accessToken, clearSession, confirmUser, isOnline, retry, user?.userId]);

  if (!isHydrated) {
    return null;
  }

  if (!accessToken) {
    return (
      <Navigate
        replace
        state={{ from: `${location.pathname}${location.search}${location.hash}` }}
        to="/login"
      />
    );
  }

  const offline = !isOnline || unreachable;
  const onDownloads = location.pathname.replace(/\/$/u, "") === "/downloads";
  if (offline && offlineAccount && !onDownloads && !user) return <Navigate to="/downloads" replace />;
  if (!user && !(offlineAccount && onDownloads)) {
    return (
      <div className="app-shell">
        <section className="panel loading-panel">
          <p className="eyebrow">Sesión</p>
          <h2>{offline ? "No se pudo conectar" : "Recuperando tu biblioteca"}</h2>
          <p className="subdued">{offline
            ? "Conéctate una vez con tu cuenta en este navegador para poder escuchar sus descargas sin conexión."
            : "Estamos validando tu usuario y tus permisos."}</p>
          {offline ? <button className="secondary-button" disabled={!isOnline} onClick={() => setRetry((value) => value + 1)} type="button">Reintentar</button> : null}
        </section>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-lockup">
          <RabbitMark className="brand-mark" title="El conejo lector" />
          <div className="brand-copy">
            <p className="eyebrow">
              El conejo lector <VersionActivity />
            </p>
            <h1>Biblioteca contada</h1>
          </div>
        </div>
        <nav className="topnav">
          {!offline && user ? <NavLink className={({ isActive }) => (isActive ? "topnav-link active" : "topnav-link")} to="/">
            Estantería
          </NavLink> : null}
          <NavLink className={({ isActive }) => (isActive ? "topnav-link active" : "topnav-link")} to="/downloads">
            Descargas
          </NavLink>
          {!offline && user?.role === "ADMIN" ? (
            <NavLink className={({ isActive }) => (isActive ? "topnav-link active" : "topnav-link")} to="/users">
              Usuarios
            </NavLink>
          ) : null}
        </nav>
        <div className="topbar-actions">
          {!offline && user ? <ProfileMenu onLogout={async () => {
            if (await confirmPendingNavigation()) {
              clearSession();
            }
          }} user={user} /> : <button className="secondary-button" onClick={clearSession} type="button">Cerrar sesión</button>}
        </div>
      </header>
      <main>
        {offline && offlineAccount && !onDownloads ? <Navigate to="/downloads" replace /> : null}
        {onDownloads && offlineAccount ? <Outlet key={offlineAccount.userId} context={{
          account: offlineAccount,
          canCheckDownloads: !offline && user?.userId === offlineAccount.userId,
          offline,
          retryConnection: unreachable && isOnline ? () => setRetry((value) => value + 1) : null
        } satisfies DownloadsPageProps} /> : <AnimatedRouteOutlet />}
      </main>
    </div>
  );
}

function StartupHydrator() {
  const hydrateFromStorage = useAuthStore((state) => state.hydrateFromStorage);

  useEffect(() => {
    hydrateFromStorage();
    function syncSession(event: StorageEvent) {
      if (event.key === null || event.key === "lector.accessToken") hydrateFromStorage();
    }
    window.addEventListener("storage", syncSession);
    return () => window.removeEventListener("storage", syncSession);
  }, [hydrateFromStorage]);

  return null;
}

function DownloadsRoute() {
  const props = useOutletContext<DownloadsPageProps | undefined>();
  return props ? <DownloadsPage {...props} /> : null;
}

const router = createBrowserRouter(createRoutesFromElements(
  <>
    <Route
      path="/login"
      element={(
        <PublicOnlyRoute>
          <LoginPage />
        </PublicOnlyRoute>
      )}
    />
    <Route
      path="/reset-password"
      element={(
        <RouteScene>
          <ResetPasswordPage />
        </RouteScene>
      )}
    />
    <Route element={<ProtectedShell />}>
      <Route path="/" element={<ShelfPage />} />
      <Route path="/downloads" element={<DownloadsRoute />} />
      <Route path="/search" element={<SearchPage />} />
      <Route path="/profile" element={<ProfilePage />} />
      <Route path="/ai-settings" element={<AiSettingsPage />} />
      <Route path="/books/:bookId" element={<ReaderPage />} />
      <Route path="/books/:bookId/pages" element={<BookPagesGallery />} />
      <Route path="/books/:bookId/pages/:pageId/:action" element={<GalleryPageDestination />} />
      <Route path="/books/:bookId/ai-requests" element={<AiRequestsPage />} />
      <Route path="/books/:bookId/sections/:chapterId/ai-requests" element={<AiRequestsPage />} />
      <Route path="/books/:bookId/sections/:chapterId/summary" element={<AiRequestsPage />} />
      <Route path="/builder" element={<BookBuilderPage />} />
      <Route element={<AdminOnlyRoute />}>
        <Route path="/users" element={<UsersAdminPage />} />
      </Route>
    </Route>
    <Route path="*" element={<Navigate to="/" replace />} />
  </>
), { basename: routerBaseName });

export function AppRouter() {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <AppUpdateGate />
        <StartupHydrator />
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>
  );
}
