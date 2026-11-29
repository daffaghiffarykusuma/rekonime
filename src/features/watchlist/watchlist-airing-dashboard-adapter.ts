import { cancelIdleTask, queueIdleTask } from '../../shared/runtime/runtime-capabilities.ts';

type DashboardController = {
  update: (input: { entries: unknown; animeItems: unknown; cacheOnly?: boolean }) => Promise<unknown> | unknown;
};
type DashboardFactory = (options: Record<string, unknown>) => DashboardController;
type TaskHandle = ReturnType<typeof queueIdleTask>;
type Scheduled<T> = T | (() => T);

type AdapterOptions = {
  cancelTask?: (handle: TaskHandle) => void;
  controllerOptions?: Record<string, unknown>;
  logger?: { warn?: (message: string, meta?: Record<string, unknown>) => void } | null;
  loadDashboardFactory?: () => Promise<DashboardFactory>;
  queueTask?: (callback: () => Promise<void> | void, options?: { timeout?: number }) => TaskHandle;
};

const createWatchlistAiringDashboardAdapter = ({
  cancelTask = cancelIdleTask,
  controllerOptions = {},
  logger = null,
  loadDashboardFactory = async () => import('../airing/airing-dashboard.ts')
    .then((module): DashboardFactory => module.createAiringDashboardController),
  queueTask = queueIdleTask
}: AdapterOptions) => {
  let dashboardModulePromise: Promise<DashboardFactory> | null = null;
  let dashboardControllerPromise: Promise<DashboardController> | null = null;
  let dashboardUpdateHandle: TaskHandle = null;

  const cancelScheduledUpdate = () => {
    if (!dashboardUpdateHandle) return;
    cancelTask(dashboardUpdateHandle);
    dashboardUpdateHandle = null;
  };

  const loadAiringDashboardFactory = async () => {
    if (dashboardModulePromise) return dashboardModulePromise;
    dashboardModulePromise = loadDashboardFactory()
      .catch((error) => {
        dashboardModulePromise = null;
        throw error;
      });
    return dashboardModulePromise;
  };

  const getAiringDashboardController = async () => {
    if (dashboardControllerPromise) return dashboardControllerPromise;
    dashboardControllerPromise = loadAiringDashboardFactory()
      .then((createAiringDashboardController) => createAiringDashboardController({
        sectionId: 'airing-dashboard-section',
        subtitleId: 'airing-dashboard-subtitle',
        summaryId: 'airing-dashboard-summary',
        gridId: 'airing-dashboard-grid',
        emptyId: 'airing-dashboard-empty',
        hideWhenNoEntries: true,
        ...controllerOptions
      }))
      .catch((error) => {
        dashboardControllerPromise = null;
        throw error;
      });
    return dashboardControllerPromise;
  };

  const resolveScheduledValue = <T>(value: Scheduled<T>): T => (
    typeof value === 'function' ? (value as () => T)() : value
  );

  const scheduleUpdate = (
    entries: Scheduled<unknown>,
    animeItems: Scheduled<unknown>,
    { timeout = 2500, cacheOnly = false }: { timeout?: number; cacheOnly?: boolean } = {}
  ) => {
    cancelScheduledUpdate();

    dashboardUpdateHandle = queueTask(async () => {
      dashboardUpdateHandle = null;
      try {
        const controller = await getAiringDashboardController();
        await controller.update({
          entries: resolveScheduledValue(entries),
          animeItems: resolveScheduledValue(animeItems),
          ...(cacheOnly ? { cacheOnly: true } : {})
        });
      } catch (error) {
        logger?.warn?.('Failed to update airing dashboard', { error });
      }
    }, { timeout });

    return dashboardUpdateHandle;
  };

  return {
    cancelScheduledUpdate,
    getAiringDashboardController,
    loadAiringDashboardFactory,
    scheduleUpdate
  };
};

export { createWatchlistAiringDashboardAdapter };
