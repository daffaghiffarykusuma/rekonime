// @ts-nocheck
import {
  setHTML
} from '../../shared/security/trusted-types.js';
import { CatalogPayload } from '../catalog/catalog-payload.ts';
import { getSynopsisForAnime, renderSynopsis } from './detail-synopsis.ts';

const DETAIL_ERROR_MESSAGES = {
  catalog: 'We could not find that anime in the current catalog.',
  deepLink: 'We could not find that anime. The link may be outdated or the catalog may have changed.'
};

const renderDetailErrorState = (reason = 'catalog') => `
  <div class="error-message">
    <h2>That title is not available</h2>
    <p>${DETAIL_ERROR_MESSAGES[reason] || DETAIL_ERROR_MESSAGES.catalog}</p>
    <button class="btn btn-primary detail-close-button" data-action="close-detail">Back to browsing</button>
  </div>
`;

const normalizeDetailKey = (animeId) => String(animeId ?? '').trim();

const renderUnavailableReviews = () => `
  <div class="community-reviews">
    <h3>Community Reviews</h3>
    <p class="no-reviews">Reviews are unavailable for this title.</p>
  </div>
`;

const renderFailedReviews = () => `
  <div class="community-reviews">
    <h3>Community Reviews</h3>
    <p class="no-reviews">Failed to load community reviews.</p>
  </div>
`;

const defaultPerformanceNow = () => (
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()
);

const createDetailExperience = (host, dependencies = {}) => {
  const catalogRuntime = dependencies.catalogRuntime;
  const synopsisCache = dependencies.synopsisCache;
  let presentation;
  let media;
  let viewPromise;
  let session = null;
  let reviewRequest = 0;
  const detailCache = new Map();
  const cacheMaxSize = dependencies.cacheMaxSize || 10;

  const getPerformanceNow = () => (
    typeof host.getPerformanceNow === 'function' ? host.getPerformanceNow() : defaultPerformanceNow()
  );
  const getLogger = () => (typeof host.getLogger === 'function' ? host.getLogger() : null);
  const getLocationHref = () => (
    typeof dependencies.getLocationHref === 'function'
      ? dependencies.getLocationHref()
      : (typeof window !== 'undefined' ? window.location.href : '')
  );
  const normalizeHomePath = (url) => {
    if (typeof host.normalizeHomePath === 'function') {
      host.normalizeHomePath(url);
    }
  };
  const buildCanonicalUrl = (sourceUrl) => (
    typeof host.buildCanonicalUrl === 'function' ? host.buildCanonicalUrl(sourceUrl) : sourceUrl
  );
  const setCanonicalUrl = (url) => {
    if (typeof host.setCanonicalUrl === 'function') {
      host.setCanonicalUrl(url);
    }
  };

  const getAnimeIdFromUrl = () => {
    try {
      const href = getLocationHref();
      if (!href) return '';
      const url = new URL(href);
      const animeId = url.searchParams.get('anime');
      return animeId ? animeId.trim() : '';
    } catch {
      return '';
    }
  };

  const buildUrlForAnime = (animeId) => {
    try {
      const base = (typeof host.getBasePageUrl === 'function' ? host.getBasePageUrl() : '') || getLocationHref();
      if (!base) return '';
      const url = new URL(base);
      normalizeHomePath(url);
      if (animeId) {
        url.searchParams.set('anime', animeId);
      } else {
        url.searchParams.delete('anime');
      }
      return url.toString();
    } catch {
      return '';
    }
  };

  const updateUrlForAnime = (animeId, { replace = false } = {}) => {
    try {
      const href = getLocationHref();
      if (!href) return '';
      const url = new URL(href);
      const currentAnimeId = url.searchParams.get('anime');
      normalizeHomePath(url);

      if (animeId) {
        if (currentAnimeId === animeId && !replace) return url.toString();
        url.searchParams.set('anime', animeId);
      } else {
        if (!currentAnimeId && !replace) return url.toString();
        url.searchParams.delete('anime');
      }

      const newUrl = url.toString();
      const historyApi = dependencies.history || (typeof window !== 'undefined' ? window.history : null);
      const method = replace ? 'replaceState' : 'pushState';
      historyApi?.[method]?.({ animeId: animeId || null }, '', newUrl);
      setCanonicalUrl(buildCanonicalUrl(newUrl));
      return newUrl;
    } catch {
      return '';
    }
  };

  const loadView = dependencies.loadView || (() => Promise.all([
    import('./detail-presentation.ts'), import('./detail-media.ts')
  ]).then(([presentationModule, { createDetailMedia }]) => ({ presentation: presentationModule, createDetailMedia })));

  const ensureView = () => {
    if (!viewPromise) {
      viewPromise = loadView().then((view) => {
        presentation = view.presentation;
        media = view.createDetailMedia({
          shouldEmbedTrailers: () => Boolean(host.shouldEmbedTrailers?.()),
          shouldAutoplayTrailers: () => Boolean(host.shouldAutoplayTrailers?.())
        });
      }).catch((error) => { viewPromise = null; throw error; });
    }
    return viewPromise;
  };

  let reviewsServicePromise = null;
  let activeAnime = null;
  let activeSynopsis = '';
  const loadReviewsService = dependencies.loadReviewsService || (() => {
    if (!reviewsServicePromise) {
      reviewsServicePromise = import('./reviews.js')
        .then((module) => module.ReviewsService)
        .catch((error) => {
          reviewsServicePromise = null;
          throw error;
        });
    }
    return reviewsServicePromise;
  });

  const getDetailElements = () => {
    const modal = document.getElementById('detail-modal');
    return {
      modal,
      content: document.getElementById('detail-content'),
      modalContent: modal?.querySelector('.modal-content') || null
    };
  };

  const getAnimeData = () => {
    const list = host.getAnimeData?.();
    return Array.isArray(list) ? list : [];
  };

  const renderContent = (anime, synopsis = '') => presentation.renderDetailContent(anime, {
    animeData: getAnimeData(),
    synopsis,
    buildImageAttributes: (options) => host.buildImageAttributes(options),
    getEpisodeCount: (entry) => CatalogPayload.getEpisodeCount(entry),
    renderTrailerSection: media.render,
    renderWatchlistControls: (entry) => host.renderWatchlistControls?.(entry) || ''
  });

  const getCached = (animeId) => {
    const key = normalizeDetailKey(animeId);
    if (!key) return '';
    const entry = detailCache.get(key);
    if (!entry) return '';
    detailCache.delete(key);
    detailCache.set(key, entry);
    return entry;
  };

  const cache = (animeId, html) => {
    const key = normalizeDetailKey(animeId);
    if (!key || !html) return;
    if (detailCache.has(key)) {
      detailCache.delete(key);
    }
    while (detailCache.size >= cacheMaxSize) {
      const firstKey = detailCache.keys().next().value;
      if (firstKey) {
        detailCache.delete(firstKey);
      } else {
        break;
      }
    }
    detailCache.set(key, html);
  };

  const syncWithUrl = ({ updateUrl = true } = {}) => {
    const animeId = getAnimeIdFromUrl();
    if (animeId) {
      if (session?.animeId !== animeId) {
        return open(animeId, { updateUrl, deepLink: true });
      }
      return;
    }

    if (session?.animeId) {
      return close({ updateUrl });
    }
  };

  const refreshTrailerSection = () => {
    if (activeAnime) media?.refresh({ currentAnimeId: activeAnime.id, animeData: [activeAnime] });
  };

  const loadCommunityReviews = async (anime, fallbackSynopsis = '') => {
    const owner = session;
    const request = ++reviewRequest;
    const isCurrent = () => owner === session && request === reviewRequest;
    const reviewsSection = document.getElementById('community-reviews-section');
    const synopsisSection = document.getElementById('synopsis-section');
    const parsedMalId = Number.parseInt(anime?.malId, 10);

    if (!Number.isFinite(parsedMalId)) {
      if (synopsisSection) {
        if (fallbackSynopsis) {
          setHTML(synopsisSection, renderSynopsis(fallbackSynopsis));
        } else {
          synopsisSection.replaceChildren();
        }
      }
      if (reviewsSection) setHTML(reviewsSection, renderUnavailableReviews());
      return { status: 'unavailable' };
    }

    try {
      const reviewsService = await loadReviewsService();
      if (!isCurrent()) return { status: 'stale' };
      const data = await reviewsService.fetchReviews(parsedMalId, anime.title);
      if (!isCurrent()) return { status: 'stale' };

      if (synopsisSection) {
        const synopsis = data.description || fallbackSynopsis;
        if (synopsis) {
          setHTML(synopsisSection, renderSynopsis(synopsis));
        } else {
          synopsisSection.replaceChildren();
        }
      }
      if (reviewsSection) {
        setHTML(reviewsSection, reviewsService.renderReviewsSection(data, 'positive'));
        reviewsService.initTabSwitching(data);
      }
      if (data.description) host.updateMetaForAnime?.(anime, data.description);
      return { status: 'loaded' };
    } catch (error) {
      if (!isCurrent()) return { status: 'stale' };
      const logger = getLogger();
      if (logger?.error) {
        logger.error('Failed to load reviews', { error });
      } else {
        console.error('Failed to load reviews:', error);
      }
      if (synopsisSection && !fallbackSynopsis) synopsisSection.replaceChildren();
      if (reviewsSection) {
        let errorMarkup = renderFailedReviews();
        try {
          const reviewsService = await loadReviewsService();
          if (!isCurrent()) return { status: 'stale' };
          errorMarkup = reviewsService.renderReviewsSection(
            { positive: [], neutral: [], negative: [], description: '', error: true },
            'positive'
          );
        } catch {
          // Keep generic markup when the Reviews implementation cannot load.
        }
        if (!isCurrent()) return { status: 'stale' };
        setHTML(reviewsSection, errorMarkup);
      }
      return { status: 'failed' };
    }
  };

  const refreshCommunityReviews = () => {
    const anime = activeAnime;
    if (!anime) return Promise.resolve({ status: 'unavailable' });
    return loadCommunityReviews(anime, activeSynopsis || getSynopsisForAnime(anime, synopsisCache));
  };

  const close = ({ updateUrl = true } = {}) => {
    host.setModalVisibility?.('detail-modal', false);
    session = null;
    reviewRequest += 1;
    media?.cleanup();
    activeAnime = null;
    activeSynopsis = '';

    if (updateUrl) {
      updateUrlForAnime(null);
    }
    host.updateMetaForFilters?.();
  };

  const open = async (animeId, { updateUrl = true, deepLink = false } = {}) => {
    const openStart = getPerformanceNow();
    // Identity belongs to an opening, not a title: the same title can be reopened.
    const owner = { animeId: normalizeDetailKey(animeId), options: { updateUrl, deepLink } };
    session = owner;
    activeAnime = null;
    activeSynopsis = '';
    reviewRequest += 1;
    media?.cleanup();
    const { modal, content } = getDetailElements();
    if (!modal || !content) { session = null; return false; }
    setHTML(content, presentation ? presentation.renderDetailSkeleton() : '<p role="status">Loading details...</p>');
    host.setModalVisibility?.('detail-modal', true, { initialFocusSelector: '#close-detail' });
    try {
      await ensureView();
      if (session !== owner) return false;
      let anime = getAnimeData().find((entry) => entry?.id === owner.animeId) || null;
      // The Catalog Runtime returns at once when the full catalog is already loaded.
      if (!anime && deepLink) {
        await catalogRuntime.loadFullCatalog();
        if (session !== owner) return false;
        anime = getAnimeData().find((entry) => entry?.id === owner.animeId) || null;
      }
      if (!anime) {
        anime = owner.animeId ? (host.getWatchlistSnapshot?.(owner.animeId) || null) : null;
      }
      if (!anime) {
        if (updateUrl) updateUrlForAnime(null, { replace: true });
        host.resetMetaToDefault?.();
        setHTML(content, renderDetailErrorState(deepLink ? 'deepLink' : 'catalog'));
        host.emitEvent?.('rekonime:modal-opened', {
          animeId: owner.animeId,
          durationMs: Math.round(getPerformanceNow() - openStart),
          cached: false,
          status: 'not_found'
        });
        return false;
      }
      if (updateUrl) updateUrlForAnime(anime.id);
      renderAnime(anime, owner);
      // Enrichment belongs to this opening, including a close/reopen of the same ID.
      void catalogRuntime.loadAnimeDetailChunk(anime.id).then((detailAnime) => {
        if (session !== owner || !detailAnime || detailAnime === anime) return;
        detailCache.delete(anime.id);
        renderAnime(detailAnime, owner);
      }).catch((error) => {
        if (session === owner) getLogger()?.warn?.('Unable to enrich details', { error });
      });
      return true;
    } catch (error) {
      if (session !== owner) return false;
      getLogger()?.warn?.('Unable to load details', { error });
      setHTML(content, '<p role="alert">Details could not load. Check your connection and try again.</p><button type="button" class="btn btn-primary" data-action="retry-detail">Retry details</button>');
      return false;
    }
  };

  const renderAnime = (anime, owner) => {
    if (session !== owner) return;
    const animeId = anime.id;
    const renderStart = getPerformanceNow();
    media.cleanup();

    const { modal, content, modalContent } = getDetailElements();

    if (!modal || !content) return;

    const cachedDetail = getCached(animeId);
    const hasCachedDetail = Boolean(cachedDetail);
    const reportModalOpened = (detail = {}) => {
      host.emitEvent?.('rekonime:modal-opened', {
        animeId,
        durationMs: Math.round(getPerformanceNow() - renderStart),
        cached: hasCachedDetail,
        ...detail
      });
    };

    activeAnime = anime;
    reviewRequest += 1;
    const synopsis = getSynopsisForAnime(anime, synopsisCache);
    activeSynopsis = synopsis;
    setHTML(content, cachedDetail || renderContent(anime, synopsis));
    if (!hasCachedDetail) cache(anime.id, content.innerHTML);
    host.updateWatchlistControls?.(anime.id);

    if (modalContent) {
      modalContent.scrollTop = 0;
    }
    content.scrollTop = 0;

    host.updateMetaForAnime?.(anime, synopsis);
    media.setup(modalContent);

    void refreshCommunityReviews();
    host.onRendered?.();
    reportModalOpened({ status: 'ok' });
  };

  return {
    getCurrentAnimeId: () => session?.animeId || null,
    getAnimeIdFromUrl,
    buildUrlForAnime,
    invalidate: (animeId) => animeId == null ? detailCache.clear() : detailCache.delete(normalizeDetailKey(animeId)),
    syncWithUrl,
    refreshTrailerSection,
    toggleTrailerPlayback: () => { if (activeAnime) media?.toggle(); },
    refreshCommunityReviews,
    open,
    retry: () => session ? open(session.animeId, session.options) : Promise.resolve(false),
    close
  };
};

export { createDetailExperience };
