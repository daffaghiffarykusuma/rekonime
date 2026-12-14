# Rekonime Implicit Invariants: Formal Proofs, Counterexamples & Property Coverage

This document catalogs the implicit invariants across Rekonime's core modules, gives algebraic/inductive proofs for those that hold unconditionally, and records concrete counterexamples for every invariant that was falsified—along with the fixes and `fast-check` property tests now locking them in.

---

## 1. Scoring & Rating Evidence (`src/features/discovery/stats.ts`, `rating-evidence.ts`)

### Formally Proven Invariants
1. **Quantile Table Monotonicity (`buildStrengthQuantiles`)**:
   - *Statement*: For any finite sequence $S$ with $|S| \ge 5$, let $x_0 \le x_1 \le \dots \le x_{n-1}$ be sorted $S$. For $k \in \{0,\dots,100\}$, $r(k) = \frac{k}{100}(n-1)$ is non-decreasing, piecewise linear interpolation $I(r) = x_{\lfloor r \rfloor} + (x_{\lceil r \rceil} - x_{\lfloor r \rfloor})(r - \lfloor r \rfloor)$ is non-decreasing on non-decreasing $x$, and $R(y) = \lfloor 100y + 0.5 \rfloor / 100$ is order-preserving ($y_1 \le y_2 \implies R(y_1) \le R(y_2)$). Hence $q_0 \le q_1 \le \dots \le q_{100}$. $\blacksquare$
2. **Inverse Percentile Well-Definedness, Bounds & Monotonicity (`rawToCatalogPercentile`)**:
   - *Statement*: For any valid table $q$ ($|q| = 101$, $0 \le q_0 \le \dots \le q_{100} \le 100$) and finite $x$:
     - Let $b = |\{i : q_i < x\}|$ and $a = |\{i : q_i \le x\}|$. Since $q$ is sorted, $0 \le b \le a \le 101$.
     - Case $a > b$: returns $\frac{b + a - 1}{2} \in [0, 100]$.
     - Case $a = b = 0$: returns $0$. Case $a = b = 101$: returns $100$.
     - Case $0 < a = b < 101$: by definition $q_{b-1} < x < q_b$, so denominator $q_b - q_{b-1} > 0$ (zero division is impossible) and $(b - 1) + \frac{x - q_{b-1}}{q_b - q_{b-1}} \in (b - 1, b) \subset [0, 100]$.
     - Monotonicity follows directly from monotonicity of $b(x), a(x)$ and positive slope on each open interval $(q_{b-1}, q_b)$. $\blacksquare$
3. **Bayesian Shrinkage Convexity (`calculateRatingStrength`)**:
   - *Statement*: For $p \in [0, 100]$ and $w \in [0, 1]$, $f(p, w) = 50 + (p - 50)w = (1-w)\cdot 50 + w \cdot p \in [\min(50, p), \max(50, p)] \subseteq [0, 100]$. Clamping $\operatorname{round}(f(p, w))$ to $[1, 100]$ yields an integer in $[1, 100]$ with $|f(p, w_1) - 50| \le |f(p, w_2) - 50|$ whenever $0 \le w_1 \le w_2 \le 1$. $\blacksquare$
4. **Linear Regression Non-Degeneracy (`calculateQualityTrend`, `calculateNarrativeAcceleration`)**:
   - *Statement*: Over $X = \{0, 1, \dots, n-1\}$ with $n \ge 3$, $n\sum x_i^2 - (\sum x_i)^2 = \frac{n^2(n^2 - 1)}{12} \ge 6 > 0$. Denominator is strictly positive for all valid inputs. $\blacksquare$
5. **Prefix-Sum Shark-Jump Equivalence (`detectSharkJump`)**:
   - *Statement*: With $P_i = \sum_{j=0}^{i-1} r_j$ and $T = P_m$, $\text{preAvg}(i) = P_i / i$ and $\text{remAvg}(i) = (T - P_i) / (m - i)$ match the slice-based sums identically in $O(m)$ time instead of $O(m^2)$. $\blacksquare$

### Falsified Invariants & Counterexamples (Fixed)
| Module | Implicit Invariant | Counterexample (Before Fix) | Status |
|---|---|---|---|
| `stats.ts` | `buildScoreProfile` ignores missing scores | `[{ episodes: Array(5).fill({ score: null }) }]` coerced `Number(null) === 0` -> `{ p35: 1, p50: 1, p65: 1, source: 'derived' }` | **Fixed** + property-tested (`stats.property.test.ts`) |
| `stats.ts` | `normalizeEpisodes` preserves all explicitly numbered valid episodes | `[{ episode: 2, score: 5 }, { score: 1 }]` assigned fallback `episode: 2` to item 1, clobbering `{ episode: 2, score: 5 }` | **Fixed** + property-tested |
| `stats.ts` | `rankAnime(list, 'sharkJump')` is a strict weak order | Two titles without shark jumps yielded `Infinity - Infinity === NaN` | **Fixed** (dead 120-line method deleted) |
| `stats.ts` | `calculateRatingStrength` / `buildStrengthQuantiles` never leak `NaN` or `-0` | `calculateRatingStrength(NaN, 1, null)` returned `NaN`; `calculateMomentum` / slopes returned `-0` | **Fixed** + property-tested |
| `catalog-payload.ts` | Empty `communityScore` stays `null` | `{ id: '1', title: 'A', communityScore: '' }` produced `communityScore: 0` (`0.0/10`) | **Fixed** + property-tested |
| `rating-evidence.ts` | `getRatingSignals(anime).start` parity on compact runtime index | On compact index (`episodes: []`), `hasOpeningEvidence` requires `anime.episodes` elements with `episode ∈ [1, 3]`, returning `null` even when `threeEpisodeHook` and `ratingEvidence.positionsKnown` exist | **Documented** (preserved intentional presentation gating when detail chunk not yet loaded) |

---

## 2. Browse View Filtering & Search (`src/features/discovery/browse-filtering.ts`)

### Formally Proven Invariants
1. **Filter Idempotence (`applyFilters`)**: Since `matchesActiveFilters` and `matchesSearch` are pure predicates of each anime, $\{a \in \{a \in X : P(a)\} : P(a)\} = \{a \in X : P(a)\}$. $\blacksquare$
2. **Facet Monotonicity**: Adding an element to an AND facet (`genres`, `themes`) or adding a new active facet shrinks or preserves the matched set; adding an element to an already-non-empty OR facet (`seasonYear`, `year`, `studio`, `source`, `demographic`) expands or preserves it. $\blacksquare$
3. **Unscored-Last Preorder (`compareRankValues`)**: Mapping finite scores to $(0, -v)$ and `null` to $(1, 0)$ defines a total preorder placing every finite score (including `0`) strictly before `null`. $\blacksquare$
4. **Bigram Inverted Index Soundness (`getSearchCandidates`)**: Every matching branch of `scoreSearchMatch` and `matchesSearch` requires every query token $t \in \text{tokens}$ ($|t| \ge 2$) to appear as a contiguous substring of `compactText`. Thus every 2-char bigram of $t$ appears in `compactText`, so the smallest bigram posting list is a sound superset (0 false negatives). Queries with no token of length $\ge 2$ fall back to full scan. $\blacksquare$

### Falsified Invariants & Counterexamples (Fixed)
| Implicit Invariant | Counterexample (Before Fix) | Status |
|---|---|---|
| `areFiltersEqual` is an equivalence relation | `areFiltersEqual({ genres: ['Action', 'Drama'] }, { genres: ['Action', 'action'] })` returned `true`, while swapping arguments returned `false` | **Fixed** + property-tested (`browse-filtering.property.test.ts`) |
| URL filter round-trip | `studio: ['Studio A, Inc.']` serialized to `?studio=Studio+A%2C+Inc.` and parsed back as `['Studio A', 'Inc.']` | **Fixed** (preserves exact known facet values before comma split) + property-tested |
| `extractFilterOptions` & `getActiveFilterGroups` prototype safety | `season: 'constructor'` produced `NaN` in comparator; `filterTypeLabels['constructor']` returned `Object` function | **Fixed** (`hasOwn`) + property-tested |
| Numeric vs string `year` consistency | `extractFilterOptions` emitted numeric `[2024]`, while `matchesActiveFilters` compared against `String(anime.year)` | **Fixed** + property-tested |
| 1-character search URL sync consistency | `syncSearchToUrl('a')` cleared `searchQuery` to `''` while writing `?search=a` to the URL | **Fixed** + property-tested |

---

## 3. Recommendations, Discovery & Taste Profile (`recommendations.ts`, `discovery-shortlist.ts`, `discovery-session.ts`, `taste-profile.ts`)

### Formally Proven Invariants
1. **Jaccard & Alignment Symmetry and Bounds (`computeJaccardScore`, `computeAlignmentScore`)**: For any sets $A, B$, $J(A, B) = \frac{|A \cap B|}{|A| + |B| - |A \cap B|} = J(B, A) \in [0, 1]$ (with $0$ when empty). For finite $x, y$ and $M > 0$, $1 - \min(|x-y|, M)/M$ is symmetric and in $[0, 1]$. $\blacksquare$
2. **Pick Score Monotonicity (`scorePick`)**: $0.75 r + 2.5 c + 2 t$ has strictly positive partial derivatives in finite $(r, c, t)$. $\blacksquare$
3. **Exclusion Unification (`createDiscoveryShortlist`)**: Both `getModel` and `pickSurprise` pass the exact same `getExcludedIds()` (saved Watchlist IDs $\cup$ active Session Dismissals) into Taste Profile preparation. $\blacksquare$

### Falsified Invariants & Counterexamples (Fixed)
| Implicit Invariant | Counterexample (Before Fix) | Status |
|---|---|---|
| `selectTopByScore` respects `result.length <= limit` & `NaN` safety | `limit = 0` returned 1 item (`Math.max(1, 0)`); `limit = NaN` threw `TypeError` | **Fixed** + property-tested (`recommendations-taste.property.test.ts`) |
| `scoreAnime` / `scorePick` tolerate `NaN` `retentionScore` | `{ stats: { retentionScore: NaN }, communityScore: 9.2 }` scored `NaN` and was silently dropped | **Fixed** + property-tested |
| `normalizeProfile` tolerates `null` tag lists | `normalizeProfile({ explicit: { preferredGenres: null } })` threw `TypeError` | **Fixed** + property-tested |
| Negative inferred weights cannot invert polarity | `{ negativeGenres: [{ label: 'Action', weight: -100 }] }` added `+100` bonus instead of `0` | **Fixed** (`Math.max(0, Math.min(w, cap))`) + property-tested |
| `discovery-session` ID normalization matches Watchlist | `dismiss({ id: ' a ', title: 'A' })` was not found by `restore('a')` | **Fixed** + property-tested |
| `recommendation-eligibility` ID type normalization | Numeric `123` vs string `'123'` mismatched in `completed` Set | **Fixed** |

---

## 4. Watchlist Lifecycle, Personal Data Restore & Cache/Security (`watchlist-state.js`, `personal-data-restore.ts`, `trailer-url-policy.ts`, `html-escape.ts`, `urlSanitizer.ts`, `schema-validator.js`, `cache-manager.ts`, `airing-schedule.ts`)

### Formally Proven Invariants
1. **Watchlist Status Partition (`buildWatchlistCounts`)**: Every entry maps via `getWatchlistStatus` to exactly one of `{planned, watching, completed, dropped}`, hence $\text{planned} + \text{watching} + \text{completed} + \text{dropped} = \text{all}$. $\blacksquare$
2. **HTML / Class Sanitization Safety & Idempotence (`escapeHtml`, `escapeAttr`, `sanitizeClassList`)**: `escapeHtml` replaces every `[&<>"']` with entity sequences containing none of `[<>"']`; `sanitizeClassList` filters tokens by `/^[A-Za-z0-9_-]+$/` and deduplicates, making it idempotent ($f(f(x)) = f(x)$). $\blacksquare$
3. **MAL Import Plan Conservation (`validateMalImportPlan`)**: Enforces exact accounting `sourceRows = valid + invalid`, `valid = matched + unmatched`, `matched = creates + conflicts + unchanged`, and `skipped = sourceRows - creates - updates`. $\blacksquare$

### Falsified Invariants & Counterexamples (Fixed)
| Module | Implicit Invariant | Counterexample (Before Fix) | Status |
|---|---|---|---|
| `watchlist-state.js` | Persistence-failure atomicity across ALL commands | `setProgress`, `setLoved`, `ensureEntry` mutated live `Map` on storage write failure; `migrateLegacy` deleted `rekonime.bookmarks` even when `save()` failed | **Fixed** (all routed through atomic `commitEntries`) + stateful `fc.commands` property test (`watchlist-state.property.test.ts`) |
| `watchlist-state.js` | Progress is always a safe integer | `setProgress('a', 20, { episodeCount: 12.7 })` stored `progress: 12.7`, breaking subsequent `commitEntries` | **Fixed** (`Math.floor(episodeCount)`) + property-tested |
| `personal-data-restore.ts` | Profile-only restore atomicity from empty storage | Failed `setJSON` after partial write left `emptyProfile()` written to previously empty `rekonime.tasteProfile` | **Fixed** (`restorePersistedRaw(beforeTasteRaw)`) + property-tested (`security-and-cache.property.test.ts`) |
| `trailer-url-policy.ts` | Trailer ID cannot traverse path or inject query params; `autoplay` stripped | `{ id: '../../redirect?q=https://evil.example' }` yielded `https://www.youtube.com/redirect?...`; `?Autoplay=1` bypassed case-sensitive delete | **Fixed** + property-tested |
| `html-escape.ts` | `decodeHtmlEntities` preserves astral Unicode and never wraps 16-bit codes | `'&#x1003C;'` wrapped modulo 65536 to `'<'`; `'&#x1F600;'` corrupted to `'\uF600'`; `decodeHtmlEntities(0)` returned `''` | **Fixed** (`String.fromCodePoint` + bounds) + property-tested |
| `urlSanitizer.ts` | No credentialed URLs or scheme-relative shortcuts | `https:foo` resolved against `baseUrl`; `https://user:pass@www.youtube.com/` allowed | **Fixed** + property-tested |
| `schema-validator.js` | Prototype-key safety & non-negative progress | `validate('__proto__', {})` threw `TypeError`; `validate('toString', {})` returned `"[object Object]"`; negative `progress: -5` passed | **Fixed** (`hasOwn` + `>= 0`) + property-tested |
| `cache-manager.ts` | `allowExpired: true` parity & no stale memory resurrection | `getJSON(..., { allowExpired: true })` returned `fallback` on expired `localStorage` entries; successful `localStorage` write left stale entry in `this.memory` | **Fixed** + property-tested |
| `airing-schedule.ts` | Countdown/date formatting total & prototype-safe status | `formatCountdownLabel(Infinity, 1000)` returned `"in Infinity days"`; `normalizeWatchStatus('constructor')` returned `'constructor'` | **Fixed** + property-tested |

---

## 5. Historical Bug-Fix Property Test Coverage Matrix

All 359 commits in repository history were audited. Every pure-logic / security / state / data bug class is now backed by an automated `fast-check` property suite:

- **URL & Relative-Path Sanitization (`232420c`)**: `test/unit/url-sanitizer-fuzz.test.js`
- **MAL XML Parsing, Blank Titles & Import Plans (`506c8d2`, `0d64096`, `1a2e1c5`)**: `test/unit/mal-watchlist-import.property.test.ts`
- **Atomic Personal Data Backup Restore (`82d989b`)**: `test/unit/personal-data-restore.property.test.ts` + `test/unit/security-and-cache.property.test.ts`
- **Quantile Ranking, Evidence Gating, Sparse Episodes (`f8de80f`, `46d1d0d`, `7dcb353`, `ad50c7c`)**: `test/unit/stats.property.test.ts`
- **Unscored-Last Sorting, Partial Top-K, URL Filters & Search (`97c129a`, `cfacaee`)**: `test/unit/browse-filtering.property.test.ts`
- **Watchlist Storage Atomicity & Enrichment Preservation (`7b5d58a`, `7dcb353`)**: `test/unit/watchlist-state.property.test.ts`
- **Multi-Genre Similarity, Unified Exclusions & Taste Undo (`c0ac929`, `e6cc0b0`, `46d1d0d`)**: `test/unit/recommendations-taste.property.test.ts`
- **Trailer Policy, HTML Escaping, Class Tokens, SchemaValidator, Import Limits (`145b087`, `6918865`, `685cc47`, `a36756b`, `b67cf41`)**: `test/unit/security-and-cache.property.test.ts`
