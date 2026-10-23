# WorkSpace Layer 2 YouTube Classifier Integration

## 1. Overview and Architecture

WorkSpace uses a tiered content classification architecture:

- **Layer 1**: Deterministic domain-level analysis (allow/block/mixed).
- **Layer 2**: YouTube video-specific classification powered by the `Youtube-Video-Filter` repository.
- **Layer 3**: Future screen analysis (for non-YouTube mixed/unknown content).

```text
                         ┌──────────────────────┐
                         │       Layer 1        │
                         │   Domain Analysis    │
                         └──────────┬───────────┘
                                    │
              ┌─────────────────────┼─────────────────────┐
              │                     │                     │
           BLOCKED               ALLOWED           MIXED / UNKNOWN
              │                     │                     │
              ▼                     ▼                     ▼
         REMOVE TAB               ALLOW          Is YouTube Domain?
                                                    /           \
                                                  YES            NO
                                                  │               │
                                                  ▼               ▼
                                               Layer 2         Layer 3
                                             (YouTube)      (Future Screen
                                                               Analysis)
```

### YouTube Layer 2 Flow

```text
                     YouTube Domain
                           │
                           ▼
                 Is there a Video ID?
                    /             \
                  NO               YES
                  │                 │
                  ▼                 ▼
               NOTHING        Extract Video ID (11 chars)
             (Allow page,           │
              wait for user)        ▼
                                 Layer 2
                                    │
                                    ▼
                         POST /analyze/youtube
                                    │
                                    ▼
                          Youtube-Video-Filter
                         (dataGatherer: ANN)
                                    │
                         ┌──────────┴──────────┐
                         │                     │
                     Education             Everything Else
                         │                     │
                         ▼                     ▼
                       ALLOW             DISTRACTION
                                               │
                                               ▼
                                         Remove Tab
                                               │
                                               ▼
                                     OS Focus Notification
```

---

## 2. Core Architectural Principles

1. **Layer 2 is EXCLUSIVELY for YouTube**:
   Non-YouTube unknown or mixed domains (`web.whatsapp.com`, `telegram.org`, etc.) are **never** processed by Layer 2. They pass through and will be handled by Layer 3 (Screen Analysis) in a future phase.
2. **Video ID Only (Input Contract)**:
   The classifier expects only the 11-character YouTube video ID (e.g. `dMG_ROukJ0w`), never a full URL.
3. **No Video ID = Do Nothing**:
   Pages like `youtube.com/`, `youtube.com/results`, `youtube.com/feed/subscriptions`, and `youtube.com/@channel` do not invoke Layer 2, do not remove the tab, and do not notify.
4. **Binary Decision Mapping**:
   - `Education` &rarr; `EDUCATION_WORK` &rarr; ALLOW (tab stays open).
   - Any other category / non-education &rarr; `DISTRACTION` &rarr; REMOVE TAB immediately + OS focus notification.
5. **No `blocked.html`**:
   WorkSpace directly eliminates distracting tabs via `chrome.tabs.remove()`. No redirect, no grace period, no overlay.

---

## 3. Component Responsibilities and Implementation

### Chrome Extension

- Extractor: [`youtube_utils.js`](../browser-extension/youtube_utils.js#L35-L77) defines `extractYouTubeVideoId(url)`.
- Listener & Layer 1 Routing: [`background_simple.js#L600-L609`](../browser-extension/background_simple.js#L600-L609) identifies YouTube hosts and delegates to `handleLayer2YouTube`.
- Layer 2 Controller: [`background_simple.js#L303-L390`](../browser-extension/background_simple.js#L303-L390) handles video ID extraction, caching, race condition prevention, and decision mapping.
- Backend Dispatch: [`background_simple.js#L393-L425`](../browser-extension/background_simple.js#L393-L425) sends `POST /analyze/youtube { "video_id": videoId }`.
- Enforcement: [`background_simple.js#L427-L459`](../browser-extension/background_simple.js#L427-L459) triggers `showFocusNotification('YouTube')` and `chrome.tabs.remove(tab.id)`.

### WorkSpace AI Backend

- Route Handler: [`working_main.py#L658-L750`](../ai-backend/working_main.py#L658-L750) provides `POST /analyze/youtube`.
- Video ID Validation: Strict 11-character regex verification (`^[a-zA-Z0-9_-]{11}$`), rejecting full URLs or malformed IDs with HTTP 400.
- External Adapter: [`working_main.py#L551-L649`](../ai-backend/working_main.py#L551-L649) lazy-loads and executes `Youtube-Video-Filter/model.py:dataGatherer`.
- Caching: In-process caching keyed by `video_id` avoids redundant external API calls.

### External Dependency (`Youtube-Video-Filter`)

- Entry Point: [`model.py:dataGatherer`](../Youtube-Video-Filter/model.py#L22-L360).
- Model Architecture: Pre-trained Artificial Neural Network loaded via [`model.py:load_video_filter_model`](../Youtube-Video-Filter/model.py#L361-L369) from `video_filter.keras`, `column_transformer.joblib`, and `count_vectorizer.joblib`.
- Output: Returns `"The video {id} is an Educational content"` if predicted score > 0.5, else `"Video {id} does not seem to be an educational content."`.

---

## 4. Supported YouTube URL Formats

The extractor structurally parses URLs using `new URL(url)` and supports:

| Format Description | Example URL | Extracted Video ID |
| :--- | :--- | :--- |
| Standard watch URL | `https://www.youtube.com/watch?v=dMG_ROukJ0w` | `dMG_ROukJ0w` |
| Watch with timestamp | `https://www.youtube.com/watch?v=k7RM-ot2NWY&t=365s` | `k7RM-ot2NWY` |
| Mobile watch URL | `https://m.youtube.com/watch?v=dMG_ROukJ0w` | `dMG_ROukJ0w` |
| Short URL | `https://youtu.be/IHzfpfirE8w` | `IHzfpfirE8w` |
| Shorts URL | `https://www.youtube.com/shorts/IHzfpfirE8w` | `IHzfpfirE8w` |
| Embed URL | `https://www.youtube.com/embed/dMG_ROukJ0w` | `dMG_ROukJ0w` |
| Live stream URL | `https://www.youtube.com/live/dMG_ROukJ0w` | `dMG_ROukJ0w` |
| Legacy v path | `https://www.youtube.com/v/dMG_ROukJ0w` | `dMG_ROukJ0w` |
| No-cookie embed | `https://www.youtube-nocookie.com/embed/dMG_ROukJ0w` | `dMG_ROukJ0w` |

### Non-Video Pages (Returns `null` &rarr; DO NOTHING)

- Homepage: `https://www.youtube.com/`
- Search queries: `https://www.youtube.com/results?search_query=...`
- Subscriptions feed: `https://www.youtube.com/feed/subscriptions`
- Channel pages: `https://www.youtube.com/@channel` or `https://www.youtube.com/channel/...`

---

## 5. Single-Page Application (SPA) Race Condition Prevention

YouTube navigation is client-side (SPA). When moving from Video A to Video B, `tabs.onUpdated` fires without full page reloads.

To prevent stale classification results (e.g. Video A's classifier result completing after the user has already navigated to Video B):

1. **State tracking**: [`background_simple.js#L327`](../browser-extension/background_simple.js#L327) tracks `{ videoId, url, analyzing: true }` per `tab.id`.
2. **Pre-enforcement verification**: [`background_simple.js#L351-L368`](../browser-extension/background_simple.js#L351-L368) queries the current tab URL immediately before enforcing any action. If the active tab's current video ID does not match the video ID that was classified, the result is discarded.

---

## 6. Failure Policy (Fail-Open)

If:
- The classifier service or backend is unreachable,
- YouTube Data API quota is exceeded or fails,
- An invalid video ID is provided, or
- `Youtube-Video-Filter` raises an unhandled exception:

The backend returns `{"classification": "ERROR", "success": false}`.
The Chrome extension adopts a **fail-open** policy ([`background_simple.js#L380-L383`](../browser-extension/background_simple.js#L380-L383)), allowing the tab to stay open and logging a warning. This prevents unexpected browsing disruption due to external API failures.

---

## 7. Environment Setup

The Layer 2 classifier utilizes the YouTube Data API v3 to fetch metadata snippets:

1. Obtain an API key from [Google Cloud Console](https://console.cloud.google.com/) with YouTube Data API v3 enabled.
2. In `ai-backend/.env`, set:
   ```env
   YOUTUBE_KEY=your_actual_api_key_here
   ```
3. Never expose `YOUTUBE_KEY` inside the Chrome extension.

---

## 8. Running and Testing Layer 2

### Run Unit Tests (URL & Video ID Extractor)
```bash
node browser-extension/test_youtube_extractor.js
```

### Run Extension Integration Tests (SPA race condition, enforcement, DO_NOTHING)
```bash
node browser-extension/test_layer2_integration.js
```

### Run Backend Layer 2 Tests (Input validation, category mapping, caching, fail-open)
```bash
ai-backend/venv/Scripts/python.exe ai-backend/test_l2_youtube.py
```
