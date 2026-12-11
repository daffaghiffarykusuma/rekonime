# Rekonime Context

This context records Rekonime product language that should stay stable across runtime modules, tests, and architecture reviews.

## Language

**Watchlist Lifecycle**:
The persisted journey of an anime entry from saved intent through watching progress, completion, removal, and legacy bookmark migration. A watchlist lifecycle has many watchlist entries and one storage format.
_Avoid_: bookmark logic, saved item helper, watch status utility

**Watchlist Entry**:
A single saved anime record with an id, status, progress, timestamps, and optional snapshot used when catalog data is not loaded.
_Avoid_: bookmark, saved card, list item

**Watchlist Import**:
The user-reviewed merge of a MyAnimeList XML export into the Watchlist Lifecycle, with exact catalog matches and explicit choices for conflicting progress. A saved import remains saved if its Taste Profile refresh needs to be retried.
_Avoid_: list sync, backup restore, XML upload

**Taste Profile**:
The user's editable, cross-title recommendation preferences and exclusions, derived from explicit feedback and supported by Watchlist Lifecycle evidence. Title-specific status, progress, and affinity remain on the Watchlist Entry.
_Avoid_: recommendation settings, preference cache, personalization blob

**Viewing Preferences**:
The user's persisted playback and accessibility choices (trailer autoplay, data saver, reduced motion, high contrast, large text) together with the browser's personal-data backup status. Viewing Preferences govern playback and display behavior without altering the Taste Profile or Watchlist Lifecycle.
_Avoid_: settings blob, UI toggles, accessibility helper

**Personal Data Restore**:
The user-initiated replacement of saved Taste Profile data and, for a complete compatible export, Watchlist Lifecycle data. A complete restore changes both together or changes neither; a legacy profile-only restore leaves the Watchlist Lifecycle unchanged. Invalid Watchlist Entries and unsupported export versions change nothing.
_Avoid_: JSON merge, import helper, settings upload

**Session Dismissal**:
The user's temporary choice to set aside a recommended title during the current discovery session without changing the Taste Profile or the title's Watchlist Entry. A dismissed title stays out of the Discovery Shortlist and Surprise Me until it is restored. It can be undone and expires after four hours without discovery activity.
_Avoid_: dislike, permanent exclusion, negative taste signal

**Discovery**:
The catalog exploration behavior that powers Surprise Me and seasonal choices. Discovery consumes Taste Profile-prepared candidates for personalized selection; it does not interpret Watchlist Lifecycle evidence itself.
_Avoid_: discovery helper, random picker utility, watchlist preference logic

**Discovery Shortlist**:
The home page's small set of ranked picks and the decision the user makes about them: how many picks are shown, the chosen title awaiting Undo, and this session's Session Dismissals. It excludes saved Watchlist titles and Session Dismissals the same way for the picks and for Surprise Me.
_Avoid_: recommendation grid, rec cards, picks helper

**Rating Signals**:
The read model that turns a title's stored ratings into what surfaces display: Episode Rating Strength, Community Score, the evidence label, opening/stability/finish patterns, and the one headline signal a card leads with. Evidence gating happens here, once.
_Avoid_: decision data, score summary, retention display

**Experience Cue**:
A concise, curated label that sets expectations about a title's viewing experience or explains its fit for a viewing outcome. Experience Cues are derived through documented rules rather than displayed directly from raw catalog tags.
_Avoid_: badge, raw theme, recommendation tag

**Snapshot**:
A compact copy of anime display metadata stored inside a watchlist entry so the entry can still render before the full catalog is available.
_Avoid_: cache copy, embedded anime, fallback card data

**Catalog Runtime**:
The runtime path that loads preview catalog data, upgrades to the full catalog, falls back to cached or embedded data, and fetches detail chunks on demand.
_Avoid_: data helper, fetch wrapper, loader utility

**Browse View Filtering**:
The catalog browsing state that turns URL parameters, search text, selected facets, available facet options, active-filter summaries, and Catalog Payload entries into the filtered anime list shown on the browse view.
_Avoid_: filter helper, query utility, chip state

**Catalog Payload**:
A validated anime data package, including supported Experience Cues, loaded from preview, full, cached, embedded, or detail-chunk sources before page rendering decisions are applied.
_Avoid_: JSON blob, response data, raw catalog

**Community Score**:
The audience rating for an anime on MyAnimeList, expressed on a 0-10 scale. It describes the title's overall community rating rather than a viewer's personal preference or probability of finishing it.
_Avoid_: satisfaction score, personal rating, finish probability

**Episode Rating Strength**:
A catalog percentile on a 1-100 scale ranking an anime's episode poll ratings against the catalog, pulled toward the catalog median (50) when rating evidence is thin. It is not a retention rate, completion probability, or validated prediction of viewing behavior.
_Avoid_: finish rate, retention score, completion probability

**Score Refresh**:
A single run that updates community and episode scores for a selected set of catalog titles, saves completed work, and identifies where to resume after failures or interruption. Community and episode results are independent, so a failed fetch preserves its existing values while successful results can still be saved.
_Avoid_: score sync, refresh helper, scraper batch

**Airing Schedule**:
Live episode release metadata for watchlist entries, including AniList fetch/cache behavior, stale fallback, countdown labels, and local-time formatting.
_Avoid_: airing widget helper, countdown utility, schedule glue

**Detail Experience**:
The lifecycle of opening, refreshing, deep-linking, enriching, and closing an anime detail view, including review refresh and trailer rendering, playback, and cleanup.
_Avoid_: modal helper, details popup, anime page glue

**Runtime Capabilities**:
Browser-level capabilities shared by product flows, including idle scheduling, modal visibility, focus trapping, and page scroll locking.
_Avoid_: browser utilities, app helpers, UI plumbing

## Example Dialogue

Dev: "Should the card template decide whether to show Episode Rating Strength when only a few episodes are rated?"
Domain expert: "No. Rating Signals decides availability and the evidence label. The card renders the signal it is given."

Dev: "If a title was skipped for now, can Surprise Me still pick it?"
Domain expert: "No. The Discovery Shortlist applies the same exclusions to its picks and to Surprise Me."

Dev: "When progress changes from 0 to 2, should that be handled by the page?"
Domain expert: "No. That is a Watchlist Lifecycle transition. The page only asks to update a Watchlist Entry."

Dev: "Should 'less Romance' be stored on the anime the user dismissed?"
Domain expert: "No. Romance is a cross-title preference in the Taste Profile. The Watchlist Entry only owns the user's relationship with that title."

Dev: "Should Surprise Me infer preferred genres directly from the watchlist?"
Domain expert: "No. Taste Profile interprets Watchlist Lifecycle evidence. Discovery only applies quality rules and selects from the prepared candidates."

Dev: "Can we show Psychological directly as an explanation?"
Domain expert: "Not by default. Recommendation cards use Experience Cues with documented meaning; raw catalog tags remain available in details and advanced filters."

Dev: "What renders if the full catalog has not loaded?"
Domain expert: "Use the Snapshot on the Watchlist Entry until catalog data replaces it."

Dev: "Should the page decide whether to use IndexedDB or embedded data?"
Domain expert: "No. The Catalog Runtime chooses the Catalog Payload source; the page applies the result."

Dev: "Should filter chips, query parameters, and search matching each decide the visible catalog separately?"
Domain expert: "No. Browse View Filtering owns the selected facets, search text, URL parameters, and filtered anime list. The page only renders the current state."

Dev: "Does the URL `anime` parameter belong to filtering or the detail modal?"
Domain expert: "It belongs to the Detail Experience. Filters describe the browse view; the Detail Experience owns whether a title is open."

Dev: "Should each page flow decide how modals lock scrolling?"
Domain expert: "No. That belongs to Runtime Capabilities. Page flows only ask for a modal to open or close."

Dev: "Should the dashboard renderer decide when AniList schedule cache is stale?"
Domain expert: "No. That belongs to the Airing Schedule. The dashboard consumes a model."
