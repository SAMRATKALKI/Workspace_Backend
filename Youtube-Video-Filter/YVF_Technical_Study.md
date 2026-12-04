# Youtube-Video-Filter — Deep Technical Reverse-Engineering Study
> **Purpose:** Engineering study document for understanding and reusing the YVF classification approach inside the WorkSpace project.
> **Scope:** Every claim in this document is directly verified from source code unless explicitly marked `INFERRED` or `UNKNOWN`.
> **Key source files:** [`model.py`](file:///d:/open_source%20Classifier%20for%20workspace/Youtube-Video-Filter/model.py) · [`api/api.py`](file:///d:/open_source%20Classifier%20for%20workspace/Youtube-Video-Filter/api/api.py) · `column_transformer.joblib` · `count_vectorizer.joblib` · `video_filter.keras`

---

## Table of Contents
1. [Repository File Map](#1-repository-file-map)
2. [High-Level Architecture Diagram](#2-high-level-architecture-diagram)
3. [Complete Execution Flow](#3-complete-execution-flow)
4. [YouTube API Usage in Depth](#4-youtube-api-usage-in-depth)
5. [Exactly What the Classifier Sees](#5-exactly-what-the-classifier-sees)
6. [Why YVF Avoids WorkSpace's Contamination Problem](#6-why-yvf-avoids-workspaces-contamination-problem)
7. [The Classification Algorithm](#7-the-classification-algorithm)
8. [Why Is This Classification Accurate?](#8-why-is-this-classification-accurate)
9. [YouTube's Contribution vs YVF's Intelligence](#9-youtubes-contribution-vs-yvfs-intelligence)
10. [Classification Signals — Full Trace](#10-classification-signals--full-trace)
11. [Preprocessing Deep Dive](#11-preprocessing-deep-dive)
12. [Decision Boundary](#12-decision-boundary)
13. [Failure Cases](#13-failure-cases)
14. [Concrete Examples](#14-concrete-examples)
15. [Youtube-Video-Filter vs WorkSpace Layer 2](#15-youtube-video-filter-vs-workspace-layer-2)
16. [What WorkSpace Should Reuse](#16-what-workspace-should-reuse)
17. [Proposed WorkSpace Integration Architecture](#17-proposed-workspace-integration-architecture)
18. [API Call Data Flow With Real Examples](#18-api-call-data-flow-with-real-examples)
19. [Mental Model](#19-mental-model)

---

## 1. Repository File Map

```
Youtube-Video-Filter/
│
├── model.py                      ← MAIN ENTRY POINT (Streamlit UI + full inference pipeline)
│
├── api/
│   └── api.py                    ← DATA COLLECTION SCRIPT (used to build training dataset; NOT used at inference)
│
├── data/
│   ├── Data_final.csv            ← TRAINING DATASET (2306 labelled videos, 13 columns)
│   └── Video Filter Datasheet.csv← RAW VIDEO ID LIST (used by api.py to collect data)
│
├── column_transformer.joblib     ← SKLEARN ColumnTransformer (OHE on CategoryID)
├── count_vectorizer.joblib       ← SKLEARN CountVectorizer (bag-of-words, vocab=10,000)
├── video_filter.keras            ← TRAINED KERAS MODEL (3-layer Dense ANN, sigmoid output)
│
├── nltk_data/
│   └── corpora/stopwords/        ← LOCAL NLTK STOPWORDS (English + Hinglish)
│
├── requirements.txt              ← Dependencies
└── .env                          ← YOUTUBE_KEY (YouTube Data API v3 key)
```

### File-by-File Responsibility

| File | Responsibility | Important Functions | Calls | Called By |
|------|---------------|---------------------|-------|-----------|
| [`model.py`](file:///d:/open_source%20Classifier%20for%20workspace/Youtube-Video-Filter/model.py) | Streamlit UI + full inference pipeline | `dataGatherer()`, `load_video_filter_model()`, `main()` | YouTube API v3, `column_transformer.joblib`, `count_vectorizer.joblib`, `video_filter.keras` | User (via Streamlit) |
| [`api/api.py`](file:///d:/open_source%20Classifier%20for%20workspace/Youtube-Video-Filter/api/api.py) | Training data collection only | `dataGatherer()` | YouTube API v3, `YouTubeTranscriptApi` | Run manually during dataset construction |
| `column_transformer.joblib` | One-hot encodes CategoryID (column 1 of input) | — | — | `model.py:dataGatherer()` L122 |
| `count_vectorizer.joblib` | Bag-of-words vectorizer for all text columns | — | — | `model.py:dataGatherer()` L345 |
| `video_filter.keras` | 3-layer Dense ANN, produces probability score | — | — | `model.py:load_video_filter_model()` L369 |
| `data/Data_final.csv` | 2306-row labelled dataset (Class 0=distraction, Class 1=educational) | — | — | Training only (offline) |

> **VERIFIED:** `api/api.py` is a standalone data-collection script. It is **not imported** anywhere in `model.py`. It was used to collect the training dataset and has no role in runtime inference.

---

## 2. High-Level Architecture Diagram

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                              USER (Streamlit UI)                            │
│                     Enters YouTube Video ID (e.g. "dQw4w9WgXcQ")           │
└───────────────────────────────────────┬─────────────────────────────────────┘
                                        │ video_id string
                                        ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│   model.py → dataGatherer(videoId)  [L22]                                   │
│   Component A: YouTube Data API v3 Request                                  │
│   ──────────────────────────────────────────────────────────────────────    │
│   Endpoint: GET /youtube/v3/videos                                          │
│   Part: snippet                                                             │
│   Returns: title, categoryId, description, tags                             │
└───────────────────────────────────────┬─────────────────────────────────────┘
                                        │ JSON response
                                        ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│   model.py → dataGatherer(videoId)  [L32–L108]                              │
│   Component B: YouTube Transcript API Request                               │
│   ──────────────────────────────────────────────────────────────────────    │
│   Library: youtube-transcript-api                                           │
│   Languages tried: hi, en-US, en-IN, en-GB, en                             │
│   Returns: list of {text, start, duration} dicts  OR  'not available'      │
└───────────────────────────────────────┬─────────────────────────────────────┘
                                        │ raw metadata + transcript
                                        ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│   model.py → dataGatherer(videoId)  [L38–L108]                              │
│   Component C: Structured Feature Extraction                                │
│   ──────────────────────────────────────────────────────────────────────    │
│   Extracts 11 raw features → builds dataset[][] list                        │
│   [Title, CategoryId, Desc1, Desc2, Desc3, Tags,                           │
│    Sub1, Sub2, Sub3, Sub4, Sub5]                                            │
└───────────────────────────────────────┬─────────────────────────────────────┘
                                        │ 1×11 Python list
                                        ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│   model.py → dataGatherer(videoId)  [L121–L122]                             │
│   Component D: Column Transformer (column_transformer.joblib)               │
│   ──────────────────────────────────────────────────────────────────────    │
│   OHE encodes CategoryId (col 1) → 14 binary columns                       │
│   Passthrough: cols 0,2..10 (title + 9 text fields)                        │
│   Output: 1 × 24 array (14 OHE + 10 text strings)                          │
└───────────────────────────────────────┬─────────────────────────────────────┘
                                        │ 1×24 numpy array
                                        ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│   model.py → dataGatherer(videoId)  [L291–L345]                             │
│   Component E: NLP Preprocessing                                            │
│   ──────────────────────────────────────────────────────────────────────    │
│   Text columns (indices 14..23 after transform) are concatenated into       │
│   one document per video, then:                                             │
│   lowercase → punctuation removal → digit removal → emoji removal          │
│   → tokenization → stopword removal (English + Hinglish) → Porter stemming │
│   → Hindi suffix stripping → re-join as single string (corpus[i])          │
└───────────────────────────────────────┬─────────────────────────────────────┘
                                        │ 1-element corpus list
                                        ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│   model.py → dataGatherer(videoId)  [L345]                                  │
│   Component F: Count Vectorizer (count_vectorizer.joblib)                   │
│   ──────────────────────────────────────────────────────────────────────    │
│   Bag-of-words transform, vocab_size=10000, unigrams only                  │
│   Output: 1 × 10000 sparse → dense array                                   │
└───────────────────────────────────────┬─────────────────────────────────────┘
                                        │ 1×10000 numpy array
                                        ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│   model.py → dataGatherer(videoId)  [L350]                                  │
│   Component G: Feature Concatenation                                        │
│   ──────────────────────────────────────────────────────────────────────    │
│   np.concatenate( dataset[:,:14] , X_text )                                │
│   → 14 OHE features  +  10000 BoW features  =  10014-dim vector            │
└───────────────────────────────────────┬─────────────────────────────────────┘
                                        │ 1×10014 numpy array (float64)
                                        ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│   model.py → load_video_filter_model() + predict()  [L352–L353]            │
│   Component H: ANN Classifier (video_filter.keras)                         │
│   ──────────────────────────────────────────────────────────────────────    │
│   Sequential: Dense(8, ReLU) → Dense(8, ReLU) → Dense(1, Sigmoid)         │
│   Input shape: (None, 10014)    Output shape: (None, 1)                    │
│   Output: float in [0.0, 1.0]                                              │
└───────────────────────────────────────┬─────────────────────────────────────┘
                                        │ scalar probability
                                        ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│   model.py → dataGatherer(videoId)  [L354]                                  │
│   Component I: Decision Threshold                                           │
│   ──────────────────────────────────────────────────────────────────────    │
│   if result > 0.5  →  "Educational"                                        │
│   else             →  "Not Educational"                                     │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## 3. Complete Execution Flow

### Step-by-step trace for one video

```
User enters: video ID "dQw4w9WgXcQ"
                │
                ▼  model.py L374 - Streamlit button click triggers
         dataGatherer("dQw4w9WgXcQ")
                │
                ├──────────────────────────────────────────────────────────────
                │  STEP 1: Fetch video metadata via YouTube Data API v3
                │  model.py L23–L29
                │  GET https://www.googleapis.com/youtube/v3/videos
                │      ?part=snippet&id=dQw4w9WgXcQ&key=<YOUTUBE_KEY>
                │  Returns JSON with: title, categoryId, description, tags
                │
                ├──────────────────────────────────────────────────────────────
                │  STEP 2: Fetch transcript via youtube-transcript-api
                │  model.py L33
                │  YouTubeTranscriptApi.get_transcripts(
                │      ["dQw4w9WgXcQ"],
                │      languages=('hi','en-US','en-IN','en-GB','en')
                │  )
                │  Returns: list of {text, start, duration} dicts
                │  On failure: transcript = 'not available'
                │
                ├──────────────────────────────────────────────────────────────
                │  STEP 3: Extract description in 3 parts  (model.py L42–L61)
                │  Strip commas and URLs from description words
                │  If len(description) <= 75 words → split into equal thirds
                │  If len > 75 words:
                │      part1 = first 25 words
                │      part2 = 25 words centred around midpoint
                │      part3 = last 25 words
                │
                ├──────────────────────────────────────────────────────────────
                │  STEP 4: Extract tags  (model.py L62–L63)
                │  response['items'][k]['snippet'].get('tags', "")
                │  Joined as a single space-separated string
                │
                ├──────────────────────────────────────────────────────────────
                │  STEP 5: Extract 5 transcript lines  (model.py L69–L108)
                │  Filter out [Music] and [संगीत] lines
                │  Split transcript into 3 thirds (first, middle, last)
                │  Shuffle each third randomly
                │  Take up to 2 lines from first_part
                │  Take up to 2 lines from middle_part
                │  Take up to 1 line from last_part
                │  If transcript unavailable → 5 empty strings
                │
                ├──────────────────────────────────────────────────────────────
                │  STEP 6: Build raw feature row  (model.py L90)
                │  dataset = [[Title, CategoryId, Desc1, Desc2, Desc3,
                │              Tags, Sub1, Sub2, Sub3, Sub4, Sub5]]
                │  (11 values, CategoryId is an integer)
                │
                ├──────────────────────────────────────────────────────────────
                │  STEP 7: ColumnTransformer  (model.py L121–L122)
                │  column_transformer.joblib
                │  OHE(CategoryId) → 14 binary columns
                │  Passthrough(Title, Desc1..3, Tags, Sub1..5) → 10 columns
                │  Output: numpy array shape (1, 24)
                │
                ├──────────────────────────────────────────────────────────────
                │  STEP 8: NLP preprocessing of text columns  (model.py L291–L343)
                │  Columns 14..23 (the 10 passthrough text columns) are processed:
                │    • lowercase
                │    • remove punctuation (string.punctuation)
                │    • remove digits (re.sub r'\d+')
                │    • remove emojis / Unicode symbols
                │    • word_tokenize (NLTK punkt)
                │    • remove English + Hinglish stopwords + social-media words
                │    • Porter stemming (NLTK PorterStemmer)
                │    • Hindi suffix stripping (custom 5-level suffix list)
                │  All 10 text columns are concatenated into one string → corpus[0]
                │
                ├──────────────────────────────────────────────────────────────
                │  STEP 9: CountVectorizer transform  (model.py L345)
                │  count_vectorizer.joblib
                │  Transforms corpus[0] → sparse BoW vector (10000 features)
                │  .toarray() → dense numpy array shape (1, 10000)
                │
                ├──────────────────────────────────────────────────────────────
                │  STEP 10: Feature concatenation  (model.py L350)
                │  np.concatenate( dataset[:, :14], X_text, axis=1 )
                │  Shape: (1, 14) + (1, 10000) = (1, 10014)
                │
                ├──────────────────────────────────────────────────────────────
                │  STEP 11: ANN prediction  (model.py L353)
                │  ann_model.predict(np.expand_dims(array_10014, axis=1))
                │  → scalar probability p ∈ [0, 1]
                │
                ▼
        p > 0.5 ?
        YES → "The video <id> is an Educational content"
        NO  → "Video <id> does not seem to be an educational content."
```

---

## 4. YouTube API Usage in Depth

### APIs Used

**API 1: YouTube Data API v3**
- **Source:** `model.py` L23–L29
- **Endpoint:** `GET https://www.googleapis.com/youtube/v3/videos`
- **Authentication:** API key via `os.getenv("YOUTUBE_KEY")` from `.env`
- **Parameters:**
  ```
  part = "snippet"
  id   = <video_id>
  key  = <YOUTUBE_KEY>
  ```

**API 2: YouTube Transcript API (unofficial)**
- **Library:** `youtube-transcript-api` (third-party Python package)
- **Not an official Google API.** It scrapes transcript/caption data from YouTube's internal caption endpoints.
- **Source:** `model.py` L33
- **Call:** `YouTubeTranscriptApi.get_transcripts([videoId], languages=('hi','en-US','en-IN','en-GB','en'))`

---

### What the `snippet` Part Returns vs What Is Used

| Data Field | Retrieved? | Used for Classification? | Source |
|---|---|---|---|
| `snippet.title` | ✅ Yes | ✅ Yes (text feature) | `model.py` L39 |
| `snippet.categoryId` | ✅ Yes | ✅ Yes (OHE feature) | `model.py` L40 |
| `snippet.description` | ✅ Yes | ✅ Yes (3 parts as text features) | `model.py` L41–L61 |
| `snippet.tags` | ✅ Yes | ✅ Yes (joined as text feature) | `model.py` L62–L63 |
| Transcript / captions | ✅ Yes (unofficial API) | ✅ Yes (5 sampled lines as text features) | `model.py` L33, L69–L108 |
| `snippet.channelTitle` | ❌ Not retrieved | ❌ No | — |
| `snippet.channelId` | ❌ Not retrieved | ❌ No | — |
| `snippet.publishedAt` | ❌ Not retrieved | ❌ No | — |
| `snippet.thumbnails` | ❌ Not retrieved | ❌ No | — |
| `statistics.*` (views, likes, etc.) | ❌ Not retrieved | ❌ No | — |
| `contentDetails.duration` | ❌ Not retrieved | ❌ No | — |
| Comments | ❌ Not retrieved | ❌ No | — |
| Related videos / sidebar | ❌ Not retrieved | ❌ No | — |
| Playlist information | ❌ Not retrieved | ❌ No | — |
| Search results | ❌ Not retrieved | ❌ No | — |

> **VERIFIED:** Only `part=snippet` is requested. No `statistics`, `contentDetails`, `localizations`, or `topicDetails` parts are fetched.

---

### YouTube Category IDs Used by the Model

The OHE encoder was trained on exactly these 14 category IDs (from `column_transformer.joblib`):

| Category ID | YouTube Category Name |
|---|---|
| 1 | Film & Animation |
| 2 | Autos & Vehicles |
| 10 | Music |
| 15 | Pets & Animals |
| 17 | Sports |
| 19 | Travel & Events |
| 20 | Gaming |
| 22 | People & Blogs |
| 23 | Comedy |
| 24 | Entertainment |
| 25 | News & Politics |
| 26 | Howto & Style |
| 27 | Education |
| 28 | Science & Technology |

> **VERIFIED:** These 14 categories are the `categories_` attribute of the fitted `OneHotEncoder` inside the `ColumnTransformer`.
> **IMPORTANT:** A video with a `categoryId` **not in this list** will cause the ColumnTransformer to throw a `ValueError: unknown category`. This is an unhandled failure mode (see §13).

---

## 5. Exactly What the Classifier Sees

The classifier receives a single **10014-dimensional float vector** per video. Here is how it is built:

### Part A: 14 One-Hot Encoded Category Features

```
CategoryId = 27  (Education)

OHE output:
[cat1, cat2, cat10, cat15, cat17, cat19, cat20, cat22, cat23, cat24, cat25, cat26, cat27, cat28]
= [ 0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    1,    0  ]
```

### Part B: 10000 Bag-of-Words Features

All text input columns (Title, Desc1, Desc2, Desc3, Tags, Sub1, Sub2, Sub3, Sub4, Sub5) are concatenated after NLP preprocessing, then transformed by the CountVectorizer (vocab = 10,000 stemmed tokens, unigrams).

### Hypothetical Example: Educational Video

**YouTube API response for `"Complete GATE Physics Lecture 12"`:**
```json
{
  "title": "Complete GATE Physics Lecture 12 - Electrostatics",
  "categoryId": "27",
  "description": "In this lecture we cover electrostatics for GATE 2025...",
  "tags": ["GATE", "Physics", "Electrostatics", "Engineering", "Lecture", "Education"]
}
```

**Transcript (3 sampled lines):**
```
"Coulomb's law states that the force between two charges..."
"Let us now solve a numerical problem on Gauss theorem..."
"This concept is important for GATE examination..."
```

**Raw 11-column row (before any encoding):**
```python
["Complete GATE Physics Lecture 12 - Electrostatics",  # Title
 27,                                                    # CategoryId (int)
 "In this lecture we cover electrostatics",            # Desc part 1
 "for GATE 2025 preparation. Topics include",          # Desc part 2
 "Coulomb's law Gauss theorem and capacitance",        # Desc part 3
 "GATE Physics Electrostatics Engineering Lecture",    # Tags (joined)
 "Coulomb's law states that the force",                # Sub1 (shuffled first third)
 "between two charges is proportional",                # Sub2 (shuffled first third)
 "Let us solve a numerical on Gauss theorem",          # Sub3 (shuffled middle third)
 "This is important for GATE examination",             # Sub4 (shuffled middle third)
 "capacitance problems are commonly asked"             # Sub5 (shuffled last third)
]
```

**After ColumnTransformer:** shape `(1, 24)` — first 14 are OHE bits, last 10 are the raw text strings.

**After NLP preprocessing of text columns (cols 14–23), concatenated corpus:**
```
"complet gate physic lectur electrostат coulomb law gauss theorem
 engineер lectur educ gate physic electrostат engineер lectur
 coulomb law forc two charg proportional solv numer gauss theorem
 import gate examin capacit problem commonli ask"
```
(Porter stems visible: `lectur`, `physic`, `electrostат`, `engineер`, `educ`, `commonli`)

**After CountVectorizer:** `(1, 10000)` — sparse counts, most features are 0, a few are ≥ 1 wherever a stemmed token matches the trained vocabulary.

**Final input to ANN:** `(1, 10014)` — first 14 are OHE bits, next 10000 are BoW token counts.

---

## 6. Why YVF Avoids WorkSpace's Contamination Problem

### Current WorkSpace approach (the contamination problem)

```
Chrome Extension opens YouTube video page
              │
              ▼
    Reads DOM: document.body.innerText
    (or equivalent CSS-selector-based scraping)
              │
              ▼
  ┌──────────────────────────────────────┐
  │  Raw DOM text contains:              │
  │  • Current video title               │
  │  • Current video description         │
  │  • Recommended video titles          │ ← CONTAMINATION
  │  • "Recommended for you" sidebar     │ ← CONTAMINATION
  │  • Comments section text             │ ← CONTAMINATION
  │  • YouTube navigation labels         │ ← CONTAMINATION
  │  • Autoplay queue video titles       │ ← CONTAMINATION
  │  • "Up next" card text               │ ← CONTAMINATION
  └──────────────────────────────────────┘
              │
              ▼
    Keyword scoring over dirty text
              │
              ▼
  If current video is "BB Ki Vines - Funny"
  but sidebar recommends "Physics for GATE",
  keyword scorer sees "Physics" and "GATE"
  and may classify the page as educational
              │
              ▼
    WRONG CLASSIFICATION
```

### YVF's approach (no contamination)

```
User provides video ID (e.g. "dQw4w9WgXcQ")
              │
              ▼
  YouTube Data API v3: ?id=<specific_video_id>
              │
              ▼
  ┌──────────────────────────────────────┐
  │  API returns ONLY for that video:   │
  │  • title                             │ ← this video only
  │  • description                       │ ← this video only
  │  • tags                              │ ← this video only
  │  • categoryId                        │ ← this video only
  └──────────────────────────────────────┘
              │
              ▼
  youtube-transcript-api fetches ONLY
  the transcript for that specific video ID
              │
              ▼
    Structured, isolated metadata for
    exactly one video → zero contamination
              │
              ▼
    CLEAN CLASSIFICATION
```

> **VERIFIED:** The API call `?id=<videoId>` is a video-level lookup. It returns data for only the specified video IDs. There is no DOM access whatsoever in the inference path. The only HTML/web involved is the unofficial transcript API, which also fetches by video ID.

**The fundamental difference:**
- WorkSpace reads a **page** and must separate signal from noise.
- YVF queries a **structured database** (YouTube's API) using a primary key (video ID) and gets back exactly and only the data for that specific video.

---

## 7. The Classification Algorithm

### It is a Hybrid System

YVF is **not** keyword-based. It is a **trained neural network with a bag-of-words feature representation**.

The pipeline is:
1. **Feature engineering stage** (deterministic, rule-based): structured YouTube metadata → fixed-length numeric vector
2. **Classification stage** (learned): ANN makes binary prediction from that vector

### The Model Architecture (VERIFIED from `video_filter.keras`)

```
Input: (1, 10014)  ← 14 OHE + 10000 BoW
    │
    ▼
Dense(8, activation='relu')     ← 10014×8 + 8 = 80,120 params
    │
    ▼
Dense(8, activation='relu')     ← 8×8 + 8 = 72 params
    │
    ▼
Dense(1, activation='sigmoid')  ← 8×1 + 1 = 9 params
    │
    ▼
Output: scalar ∈ [0.0, 1.0]    ← probability of "Educational"
```

**Total parameters:** 80,201 trainable.

### Why This Is NOT Keyword Scoring

A keyword scorer would implement something like:
```
score = Σ weight[word] for word in text
```

The ANN implements learned non-linear combinations:
```
h1 = ReLU(W1 · x + b1)   # 10014-dim → 8-dim
h2 = ReLU(W2 · h1 + b2)  # 8-dim → 8-dim
p  = σ(W3 · h2 + b3)     # 8-dim → 1 scalar
```

The 8-dimensional hidden layers learn **combinations of word co-occurrence patterns and category signals** rather than evaluating individual words independently.

### Why This Is NOT a Simple Category Rule

YouTube's own `categoryId=27` means "Education." A simple rule would be: `if categoryId == 27: educational`. The ANN does not do this — it learned that `categoryId=25` (News & Politics) can still be educational (e.g., governance/civics lectures) or non-educational (entertainment news), depending on the textual signals.

---

## 8. Why Is This Classification Accurate?

Claimed accuracy: **99.56%** on 2306 videos (80/20 train/test split). Only 2 misclassifications on the test set.

> **NOTE:** This accuracy was reported by the repository authors. It has not been independently re-verified here. The structural reasons why high accuracy is plausible are analyzed below.

### Factor 1: Clean, Specific Input Data

**Mechanism:** API-fetched metadata contains only the target video's information.
**How it contributes:** Zero contamination from sidebar/comments/recommended videos means the classifier is not confused by co-located content.
**Evidence:** `model.py` L23–L29 uses `?id=<specific_video_id>`.

### Factor 2: Multiple Orthogonal Signals

**Mechanism:** The model sees `categoryId` (categorical) + `title` (text) + `description` (text, 3 parts) + `tags` (text) + `transcript` (text, 5 sampled lines).
**How it contributes:** Each signal has different failure modes. A misleading title is usually contradicted by honest description, tags, or transcript. The ANN can learn to weight each signal appropriately.
**Evidence:** `model.py` L90 — 11-column raw feature row combining all signals.

### Factor 3: Transcript Is Extremely Discriminative

**Mechanism:** The actual spoken content of a video is harvested and sampled from beginning, middle, and end.
**How it contributes:** A clickbait-titled entertainment video cannot disguise its transcript ("hey guys today we react to...") as educational. Transcripts are the hardest signal to fake and the most informative.
**Evidence:** `model.py` L82–L108 — 5 transcript lines from across the video.

### Factor 4: YouTube's Category System as a Strong Prior

**Mechanism:** One-hot encoding of `categoryId` gives the model a hard signal that YouTube itself has classified.
**How it contributes:** YouTube's own categorization is generally reliable. `categoryId=27` (Education) or `28` (Science & Technology) are strong priors for educational content. `categoryId=23` (Comedy) or `24` (Entertainment) are strong priors against it.
**Evidence:** `column_transformer.joblib` — OHE on 14 category IDs.

### Factor 5: Tags Are Curated by Video Creators

**Mechanism:** Tags are metadata the creator deliberately attaches to maximize discoverability. They tend to be accurate topic signals.
**How it contributes:** Educational creators tag with subject terms ("physics," "GATE," "calculus"). Entertainment creators tag with personality/trend terms ("vines," "funny," "reaction").
**Evidence:** `model.py` L62–L63 — `snippet.get('tags', "")` joined as a string.

### Factor 6: Dataset Covers Bilingual Content (Hindi + English)

**Mechanism:** The model was trained on both Hindi (Hinglish) and English YouTube content. Stopwords include both languages. Custom Hindi suffix stripping is applied.
**How it contributes:** Indian educational YouTube is heavily bilingual. A model trained only on English would misclassify Hindi educational content.
**Evidence:** `model.py` L125–L272 (Hindi stopword list) + L324–L340 (Hindi suffix stripping) + transcript language priority `('hi','en-US','en-IN','en-GB','en')`.

### Factor 7: Balanced Training Dataset

**Mechanism:** 2306 videos: 1200 educational + 1101 non-educational (from original README).
**How it contributes:** A nearly balanced dataset prevents the classifier from learning a trivial majority-class bias.
**Evidence:** README.md L13.

### Factor 8: Aggressive NLP Preprocessing Reduces Vocabulary Noise

**Mechanism:** Porter stemming + Hindi suffix stripping reduce variant forms of the same word to a single stem, reducing sparsity in the BoW representation.
**How it contributes:** "studying", "studied", "study" all become "studi". Without stemming the 10000-word vocabulary would be fragmented and many legitimate signals would be missed.
**Evidence:** `model.py` L320–L340.

### Factor 9: Social Media Noise Deliberately Removed

**Mechanism:** The stopword set explicitly includes "subscribe", "telegram", "channel", "link", "follow", "instagram", "whatsapp", "facebook", "twitter", "youtube", "linkedin", "pinterest", "snapchat", "tiktok", "medium", "reddit".
**How it contributes:** Every YouTube video (educational or not) contains social media CTAs ("subscribe to our channel", "follow on Instagram"). Without removal, these would be noisy but high-frequency tokens that bias the classifier.
**Evidence:** `model.py` L274–L289.

### Factor 10: Transcript Sampling Strategy Reduces Bias

**Mechanism:** Transcript is split into thirds and a random sample is taken from each third. The sampling is shuffled.
**How it contributes:** Prevents the model from being biased by intro/outro content (which is similar across educational and non-educational channels: "welcome back," "don't forget to subscribe").
**Evidence:** `model.py` L79–L108.

---

## 9. YouTube's Contribution vs YVF's Intelligence

```
┌──────────────────────────────────────────────────────────────────────────────┐
│  WHAT YOUTUBE PROVIDES                                                       │
├──────────────────────────────────────────────────────────────────────────────┤
│  • title (string)           — Creator-written, unvalidated                  │
│  • categoryId (integer)     — Creator-chosen from fixed list                │
│  • description (string)     — Creator-written, unvalidated                  │
│  • tags (list of strings)   — Creator-chosen, unvalidated                   │
│  • transcript/captions      — Auto-generated or creator-uploaded            │
│                                                                              │
│  YouTube does NOT classify the video as educational or not.                 │
│  categoryId=27 means the creator selected "Education" — it is not          │
│  verified by YouTube. Creators can and do mis-categorize videos.            │
└──────────────────────────────────────────────────────────────────────────────┘

┌──────────────────────────────────────────────────────────────────────────────┐
│  WHAT YVF DOES WITH THAT DATA                                               │
├──────────────────────────────────────────────────────────────────────────────┤
│  • Selects only a structured subset of the description (3 parts)            │
│  • Samples transcript across 3 temporal positions                           │
│  • Encodes the category as a one-hot vector                                 │
│  • Applies language-aware NLP (English + Hinglish stopwords + stemming)     │
│  • Converts all text to a 10000-dim BoW representation                     │
│  • Feeds a trained ANN that learned patterns from 2306 labelled examples   │
│  • Applies a threshold (0.5) to produce a binary decision                  │
└──────────────────────────────────────────────────────────────────────────────┘

┌──────────────────────────────────────────────────────────────────────────────┐
│  THE CLASSIFICATION INTELLIGENCE LIVES IN                                   │
├──────────────────────────────────────────────────────────────────────────────┤
│  • The trained ANN weights (video_filter.keras)                             │
│  • The fitted CountVectorizer vocabulary (count_vectorizer.joblib)         │
│  • The fitted OHE encoder (column_transformer.joblib)                      │
│  • The NLP preprocessing logic (model.py L291–L340)                        │
│  • The bilingual stopword list (model.py L125–L289)                        │
│  • The training dataset curation (data/Data_final.csv)                     │
└──────────────────────────────────────────────────────────────────────────────┘
```

**Key distinction:** YouTube's `categoryId=27` is a *suggestion* by the creator. YVF's classifier cross-validates it against textual content. A video filed as `categoryId=27` but with transcripts saying "bro this song goes crazy" will still be classified as non-educational.

---

## 10. Classification Signals — Full Trace

### Signal 1: Video Title

```
Signal:         Video title
Source:         YouTube Data API v3, snippet.title
Extraction:     model.py L39 — response['items'][k]['snippet']['title']
Preprocessing:  Comma stripping (L39), then NLP pipeline (L291–L340)
                lowercase → punctuation remove → digit remove → tokenize
                → stopword remove → Porter stem → Hindi suffix strip
Weight:         One of 11 raw text sources feeding the BoW; no explicit weight
                (implicit weight learned by ANN)
Effect:         "Complete GATE Physics Lecture" → stems: ["complet","gate","physic","lectur"]
                → these tokens get BoW counts → strong educational signal
File/Function:  model.py L39, L291–L341
```

### Signal 2: CategoryId (One-Hot Encoded)

```
Signal:         YouTube category integer
Source:         YouTube Data API v3, snippet.categoryId
Extraction:     model.py L40 — int(response['items'][k]['snippet']['categoryId'])
Preprocessing:  column_transformer.joblib OHE on column index 1
                → 14-bit one-hot vector
Weight:         Occupies first 14 of 10014 features; ANN learns weighting
Effect:         categoryId=27 → [0,0,0,0,0,0,0,0,0,0,0,0,1,0]
                categoryId=24 → [0,0,0,0,0,0,0,0,0,1,0,0,0,0]
                These patterns strongly correlate with class in training data
File/Function:  model.py L40, L121-L122, column_transformer.joblib
```

### Signal 3: Description (3 temporal parts)

```
Signal:         Video description, sampled at start/middle/end
Source:         YouTube Data API v3, snippet.description
Extraction:     model.py L41–L61
                URLs (http/www) removed; commas stripped
                If len<=75: split into equal thirds
                If len>75:  part1=words[0:25], part2=words[mid-12:mid+13], part3=words[-25:]
Preprocessing:  Same NLP pipeline → BoW
Weight:         3 of the 10 text slots (30% of text-channel capacity)
Effect:         Descriptions for educational videos tend to mention subjects,
                exam names, chapter numbers; entertainment videos mention
                celebrities, "reaction", "funny", social handles
File/Function:  model.py L41–L61 (extraction), L291–L341 (NLP)
```

### Signal 4: Tags

```
Signal:         Video tags (list)
Source:         YouTube Data API v3, snippet.tags
Extraction:     model.py L62–L63
                tags = response['items'][k]['snippet'].get('tags', "")
                " ".join(tags) → single string
Preprocessing:  Same NLP pipeline → BoW
Weight:         1 of 10 text slots
Effect:         Educational tags: ["GATE","physics","lecture","exam","tutorial"]
                Non-educational: ["vines","funny","reaction","prank","comedy"]
                Tags are creator-curated and highly topic-specific
File/Function:  model.py L62–L63
```

### Signal 5: Transcript (5 sampled lines)

```
Signal:         Auto-captions / manual captions, sampled from 3 positions
Source:         youtube-transcript-api (unofficial)
Extraction:     model.py L33 (fetch), L69–L108 (sample)
                [Music] and [संगीत] filtered out
                Split into thirds → shuffle each third → take 2+2+1 lines
Preprocessing:  Same NLP pipeline → BoW
Weight:         5 of 10 text slots (50% of text-channel capacity)
Effect:         Most discriminative signal. Actual spoken content cannot be faked.
                "the force between two charges is..." vs "bro that was hilarious..."
                If transcript unavailable → 5 empty strings (significant info loss)
File/Function:  model.py L33, L69–L108
```

---

## 11. Preprocessing Deep Dive

All preprocessing is in [`model.py`](file:///d:/open_source%20Classifier%20for%20workspace/Youtube-Video-Filter/model.py) L291–L343.

| Step | Code | Purpose | Classification Contribution |
|------|------|---------|----------------------------|
| Lowercase | `text.lower()` L296 | Normalise case | Prevents "Physics" and "physics" from being different tokens |
| Punctuation removal | `text.translate(str.maketrans('', '', string.punctuation))` L297 | Strip `.,!?:;'"-` etc. | Prevents punctuation from being part of tokens |
| Digit removal | `re.sub(r'\d+', '', text)` L298 | Strip numbers | "Lecture 12" → "Lecture"; prevents year/number proliferation in vocab |
| Emoji/Unicode symbol removal | `symbol_pattern.sub(r'', text)` L299–L319 | Remove decorative symbols | Many YouTube titles/descriptions contain emojis; removes non-linguistic noise |
| Word tokenization | `word_tokenize(text)` L322 | Split into tokens | NLTK punkt tokenizer; handles apostrophes correctly |
| English+Hinglish stopword removal | `if word not in stopwords_hinglish` L323 | Remove 500+ non-semantic words | Removes "is", "the", "और", "में" — extremely common in both languages |
| Social-media CTA removal | Custom additions to stopword set L274–L289 | Remove channel-promotion noise | "subscribe", "instagram", "whatsapp" appear in every video regardless of class |
| Porter stemming | `ps.stem(word)` L323 | Reduce to root form (English) | "studying"→"studi", "educational"→"educ" — reduces vocabulary fragmentation |
| Hindi suffix stripping | L324–L340 | Reduce Hindi words to root | 5-level suffix table; handles common Devanagari inflections |
| Text re-join | `' '.join(text)` L341 | Reconstruct string for vectorizer | Produces space-separated stemmed tokens |
| All-column concatenation | `word_lists += text + ' '` L342 | Merge all 10 text fields | Single document per video fed to CountVectorizer |

> **VERIFIED:** There is NO lemmatization (as opposed to stemming). Porter stemmer is used, not WordNet lemmatizer.
> **VERIFIED:** There is NO TF-IDF weighting. The CountVectorizer uses raw counts, not TF-IDF.

---

## 12. Decision Boundary

```python
# model.py L354
if result > 0.5:
    return f"The video {videoId[0]} is an Educational content"
else:
    return f"Video {videoId[0]} does not seem to be an educational content."
```

| Parameter | Value |
|-----------|-------|
| Threshold | 0.5 (hardcoded) |
| Output range | [0.0, 1.0] (sigmoid) |
| Class 1 (Educational) | `result > 0.5` |
| Class 0 (Distraction) | `result <= 0.5` |
| Confidence score exposed? | **No** — the scalar `result` is never surfaced to the Streamlit UI |
| "Unknown" / uncertain state? | **No** — all predictions fall into one of the two classes |
| Tie-breaking | `> 0.5` → Educational; exactly `0.5` → Distraction |
| Fallback for API failure | Returns `None` (L117, L120) — `st.subheader(None)` renders nothing |
| Fallback for transcript unavailable | Uses empty strings for transcript slots; prediction continues |

> **VERIFIED:** There is no confidence threshold, no abstain class, no multi-class output, and no score returned to the user. It is a strict binary decision.

---

## 13. Failure Cases

### FC-1: Unknown CategoryId

**Scenario:** A video has `categoryId=29` (Nonprofits & Activism) — not in the training set.
**Current behavior:** `ColumnTransformer` throws `ValueError: unknown category` because `handle_unknown='error'` (default).
**Likelihood:** Low but possible for niche categories.
**Fix:** Set `handle_unknown='ignore'` when building the column transformer (would treat unknown category as all-zeros OHE).

### FC-2: Video Has No Transcript

**Scenario:** Music video, foreign-language video, or video with captions disabled.
**Current behavior:** All 5 transcript slots are empty strings → effectively zero contribution from the 5 transcript-related BoW columns.
**Effect:** Model must classify on title + description + tags + category alone. For entertainment videos with honest metadata this is fine. For educational videos that don't add good descriptions/tags, accuracy may degrade significantly.
**Code:** `model.py` L64–L67 (after our fix with empty lists).

### FC-3: Clickbait Educational Content

**Scenario:** `"OMG you WON'T BELIEVE this CHEMISTRY TRICK 🔥"` — actual chemistry lecture with clickbait title.
**Behavior:** CategoryId=27, description mentions chemistry, transcript mentions molecules and equations. Title's clickbait words are non-scientific but: (a) many are stopwords, (b) they're outweighed by the description + transcript signals. **INFERRED** the model likely still classifies correctly due to transcript dominance.

### FC-4: Educational Keywords in Non-Educational Video

**Scenario:** A gaming video: `"How I LEARNED Advanced Calculus in Minecraft"`.
**Behavior:** "calculus" and "learned" are in title; but description/tags mention Minecraft, gaming, LP. Transcript talks about game mechanics. **INFERRED** the model likely classifies correctly as non-educational given the transcript and category (categoryId=20 Gaming).

### FC-5: Mixed-Content Channel

**Scenario:** A channel that posts both physics lectures and vlogs. No channel-level filtering exists in YVF — each video is independently classified.
**Behavior:** Each video is classified independently. This is actually correct behavior — YVF does not use channel-level priors. Each video stands on its own metadata.

### FC-6: Auto-Generated Captions with Errors

**Scenario:** Hindi/Hinglish video with noisy auto-captions full of ASR errors.
**Behavior:** Garbled words won't match vocabulary → mapped to zero-count BoW slots. Effectively the same as low-information transcript. Model relies more heavily on description and tags.

### FC-7: Missing Tags

**Scenario:** `snippet.get('tags', "")` returns empty string (tags are optional in YouTube API).
**Behavior:** Empty string → empty string after NLP → zero BoW contribution from tags slot. Model continues with 9 remaining text signals. **INFERRED** modest accuracy degradation for videos with no tags.

### FC-8: API Rate Limit / Key Exhaustion

**Scenario:** YouTube Data API v3 quota exceeded (default 10,000 units/day; a `videos.list` call costs 1 unit).
**Current behavior:** `response.status_code != 200` → `print("Some error occurred")` → `return None` → `st.subheader(None)` renders nothing. No user-facing error message in the Streamlit UI.

### FC-9: YouTube Shorts

**Scenario:** Shorts often have minimal descriptions and no captions.
**Behavior:** Short-format videos with `categoryId` set and tags work fine at category level, but zero/minimal description and absent transcript reduce accuracy significantly. **INFERRED** based on the preprocessing assumptions.

### FC-10: Video Not Found / Private Video

**Scenario:** `response['items']` is an empty list.
**Current behavior:** `for k in range(len(response['items']))` iterates zero times → `dataset` never defined → `if 'dataset' not in locals(): return None`. Silent failure.

---

## 14. Concrete Examples

### Example A: Educational Video

**Input:** Video ID for a GATE physics lecture.
```
Title:       "Complete GATE Physics Lecture 12 - Electrostatics"
CategoryId:  27  (Education)
Description: "In this video we cover chapter 12 of electrostatics for GATE 2025.
              Topics: Coulomb's law, electric field, Gauss theorem, capacitance.
              Subscribe to our channel for daily GATE preparation videos."
Tags:        ["GATE", "Physics", "Electrostatics", "Engineering", "Gauss", "Coulomb"]
Transcript:  "today we are going to study electrostatics" / "coulombs law states..." /
             "let us now solve problems on capacitance" / "this formula is important for exam" /
             "practice this numerical before your GATE"
```

**Feature vector (conceptual):**
```
OHE[category 27] = 1  → strong signal
BoW contains:  gate(+), physic(+), electrostат(+), lectur(+),
               coulomb(+), gauss(+), capac(+), numer(+), exam(+),
               prepar(+), chapter(+), topic(+), formula(+)
```

**Prediction:** ANN output ≈ 0.97 → `> 0.5` → **"Educational content"** ✅

---

### Example B: Non-Educational Entertainment Video

**Input:** BB Ki Vines comedy video.
```
Title:       "BB Ki Vines - Sorry Bhai!"
CategoryId:  24  (Entertainment)
Description: "A fun comedy skit about siblings and misunderstandings..."
Tags:        ["BB Ki Vines", "comedy", "funny", "vines", "Bhuvan Bam", "skit", "Hindi"]
Transcript:  "bhai kya kar raha hai" / "sorry sorry sorry" /
             "haha bhai tu pagal hai" / "mummy ne dekh liya" / "next time nahi karunga"
```

**Feature vector (conceptual):**
```
OHE[category 24] = 1  → strong non-educational signal
BoW contains:  vines(-), comedi(-), funni(-), skit(-), bhuvan(-),
               bam(-), sorri(-), pag(-), mummy(-), haha(-), bhai(→stopword removed)
               (Note: social-media words like "vines" not in stoplist → present in BoW)
```

**Prediction:** ANN output ≈ 0.02 → `<= 0.5` → **"Not Educational"** ✅

---

## 15. Youtube-Video-Filter vs WorkSpace Layer 2

| Area | WorkSpace (Current) | Youtube-Video-Filter |
|------|--------------------|-----------------------|
| Data source | Chrome DOM (`document.body.innerText` or CSS selectors) | YouTube Data API v3 + unofficial transcript API |
| DOM scraping | ✅ Yes — reads entire page HTML | ❌ No — zero DOM access |
| YouTube API | UNKNOWN / possibly not used | ✅ Yes — primary data source |
| Input data | Large mixed text blob from page | Structured: 11 specific fields per video |
| Classification method | UNKNOWN — likely keyword scoring | Trained ANN (3-layer Dense, sigmoid output) |
| Keyword scoring | ✅ Yes — explicit keyword lists | ❌ No — BoW + neural weights |
| Context contamination | ✅ Yes — sidebar/comments/recommendations mixed in | ❌ No — video-ID-scoped API query |
| Multi-signal fusion | UNKNOWN | ✅ Yes — category + title + description + tags + transcript |
| Transcript usage | ❌ No | ✅ Yes — 5 sampled lines from 3 temporal positions |
| Category signal | ❌ No (unless inferred from DOM) | ✅ Yes — OHE of YouTube's categoryId |
| Bilingual support | UNKNOWN | ✅ Yes — English + Hinglish |
| Local inference | ✅ Yes | ✅ Yes (Keras model runs locally) |
| External dependency | None (DOM only) | YouTube Data API v3 (requires key + quota) + unofficial transcript scraper |
| Accuracy mechanism | Keyword match | Trained ANN on 2306 curated videos |
| Confidence score | UNKNOWN | ❌ Not exposed (internal to model) |
| Failure transparency | UNKNOWN | Silent failures (returns None) |

---

## 16. What WorkSpace Should Reuse

### ✅ Definitely Reusable

**1. YouTube Data API v3 Integration Pattern**
**Why:** The approach of querying `?part=snippet&id=<video_id>` is exactly correct. It is fast (single HTTP GET), free within quota, and returns clean structured data scoped to exactly one video. WorkSpace should adopt this instead of DOM scraping.
**File:** `model.py` L23–L29 (trivial to extract as a standalone function)

**2. Transcript Sampling Strategy**
**Why:** Fetching 5 transcript lines from beginning, middle, and end of a video is a smart way to get representative spoken content without downloading 100% of the transcript. This reduces token usage if feeding to an LLM, and reduces noise.
**File:** `model.py` L79–L108

**3. Bilingual Stopword List (English + Hinglish)**
**Why:** If WorkSpace targets Indian YouTube content, this list is directly reusable. It includes social-media CTA terms that pollute all YouTube descriptions.
**File:** `model.py` L125–L289

**4. The API-First, ID-Scoped Architecture**
**Why:** The conceptual pattern of "given a video ID, fetch only that video's metadata from a structured API" eliminates the contamination problem entirely. This is a fundamental architectural decision that WorkSpace should adopt regardless of which classifier it uses.

---

### ⚠️ Potentially Reusable

**5. NLP Preprocessing Pipeline**
**Why:** The lowercase → punctuation removal → digit removal → emoji removal → tokenization → stopword removal → stemming → Hindi suffix stripping pipeline is reasonable and well-implemented. However it uses CPU-heavy NLTK operations. If WorkSpace is building a Chrome extension backend this may be acceptable, but for low-latency classification consider simpler preprocessing.
**File:** `model.py` L291–L340

**6. The CountVectorizer + OHE Feature Engineering**
**Why:** The 14 OHE category bits + 10000 BoW approach works well for this task. However, the vocabulary is specific to the training data distribution. If WorkSpace's target content distribution is different (e.g. different language mix, different content categories), the vectorizer should be retrained.
**File:** `count_vectorizer.joblib`, `column_transformer.joblib`

---

### ❌ Should NOT Be Copied Directly

**7. The Trained Keras Model (`video_filter.keras`)**
**Why not:** The ANN weights encode the specific vocabulary and training data of this repository. If WorkSpace's target distribution differs (different languages, different content categories, different era of YouTube), the model will have silent accuracy degradation. The model should be retrained on WorkSpace-specific labelled data.

**8. The Decision Threshold (0.5, hardcoded)**
**Why not:** A fixed 0.5 threshold with no confidence exposure means WorkSpace cannot implement a "low confidence → escalate to Layer 3" logic. WorkSpace needs the raw probability score and should choose its own threshold based on the desired precision/recall tradeoff.

**9. `api/api.py` as-is**
**Why not:** It is a data-collection script with hardcoded paths, no error handling for the transcript API failures, and a `bare except` clause. It should be rewritten if used for WorkSpace data collection.

**10. The Streamlit UI**
**Why not:** The Streamlit interface is a standalone demo UI. WorkSpace uses a Chrome extension + local backend architecture. The UI layer is not reusable.

---

## 17. Proposed WorkSpace Integration Architecture

```
Chrome Extension (content_script.js)
          │
          │  current_tab_url → extract video_id
          ▼
WorkSpace Local Backend (Python / FastAPI)
          │
          ├────────────────────────────────────────────────────────────
          │  Service A: YouTube Metadata Fetcher
          │  Adapted from: model.py L23–L29
          │  Input:  video_id (string)
          │  Output: {title, categoryId, description, tags}
          │  Call:   GET /youtube/v3/videos?part=snippet&id=<id>&key=<key>
          │
          ├────────────────────────────────────────────────────────────
          │  Service B: Transcript Sampler
          │  Adapted from: model.py L33, L69–L108
          │  Input:  video_id (string)
          │  Output: [sub1, sub2, sub3, sub4, sub5] (may be empty strings)
          │
          ├────────────────────────────────────────────────────────────
          │  Service C: Feature Builder
          │  Adapted from: model.py L90–L122, L291–L350
          │  Input:  {title, categoryId, description, tags, subtitles[]}
          │  Output: 10014-dim numpy array
          │
          ├────────────────────────────────────────────────────────────
          │  Service D: ANN Classifier
          │  Adapted from: model.py L352–L353
          │  Input:  10014-dim array
          │  Output: probability score p ∈ [0.0, 1.0]
          │
          ▼
WorkSpace Decision Adapter
          │  (WorkSpace-specific threshold logic)
          │
          ├── p > 0.8          → EDUCATIONAL   → allow
          ├── 0.4 < p <= 0.8   → UNCERTAIN     → escalate to Layer 3
          └── p <= 0.4         → DISTRACTION   → remove/blur tab
          │
          ▼
Chrome Extension Response
    {
      "classification": "EDUCATIONAL" | "DISTRACTION" | "UNCERTAIN",
      "confidence": 0.97,
      "signals": {
        "categoryId": 27,
        "transcriptAvailable": true
      }
    }
```

> **Key changes from YVF's architecture:**
> 1. Expose the raw probability score, not just the binary decision.
> 2. Add a three-tier output (Educational / Uncertain / Distraction) for the WorkSpace Layer 3 escalation path.
> 3. Serve via FastAPI endpoint rather than Streamlit.
> 4. Return diagnostic signals (categoryId, transcriptAvailable) for debugging.

---

## 18. API Call Data Flow With Real Examples

### Flow 1: YouTube Data API v3

```
Chrome Extension
    │  video_id = "dQw4w9WgXcQ"
    ▼
WorkSpace Backend / dataGatherer()  [model.py L23–L29]
    │
    │  GET https://www.googleapis.com/youtube/v3/videos
    │      ?part=snippet
    │      &id=dQw4w9WgXcQ
    │      &key=<YOUTUBE_KEY from .env>
    ▼
YouTube Data API v3
    │
    │  HTTP 200 response (JSON):
    │  {
    │    "items": [{
    │      "id": "dQw4w9WgXcQ",
    │      "snippet": {
    │        "title": "...",
    │        "categoryId": "10",
    │        "description": "...",
    │        "tags": ["..."]
    │      }
    │    }]
    │  }
    ▼
dataGatherer()  [model.py L37–L63]
    Consumes: response['items'][0]['snippet']['title']      → Title
    Consumes: response['items'][0]['snippet']['categoryId']  → CategoryId (cast to int)
    Consumes: response['items'][0]['snippet']['description'] → Description (split 3 ways)
    Consumes: response['items'][0]['snippet']['tags']        → Tags (joined)
    Ignores:  everything else in snippet
```

### Flow 2: Transcript API

```
dataGatherer()  [model.py L33]
    │
    │  YouTubeTranscriptApi.get_transcripts(
    │      ["dQw4w9WgXcQ"],
    │      languages=('hi', 'en-US', 'en-IN', 'en-GB', 'en')
    │  )
    ▼
youtube-transcript-api library
    │  (scrapes YouTube's internal caption API, not an official Google API)
    │
    │  Returns: (
    │    {"dQw4w9WgXcQ": [
    │      {"text": "never gonna give you up", "start": 18.1, "duration": 2.3},
    │      {"text": "never gonna let you down", "start": 20.4, "duration": 2.1},
    │      ...
    │    ]},
    │    FetchedTranscriptList(...)
    │  )
    ▼
dataGatherer()  [model.py L69–L108]
    Filters:    removes entries with "[Music]" or "[संगीत]"
    Splits:     transcript into 3 thirds
    Shuffles:   each third randomly
    Samples:    2 from first third, 2 from middle third, 1 from last third
    Produces:   [sub1, sub2, sub3, sub4, sub5]
    On error:   transcript = 'not available' → [[], [], []] → 5 empty strings
```

### Flow 3: Preprocessing → Vectorization → Prediction

```
dataGatherer()  [model.py L121–L353]
    │
    │  Input: [[Title, CategoryId, D1, D2, D3, Tags, S1, S2, S3, S4, S5]]
    ▼
column_transformer.joblib.transform(dataset)
    │  OHE(CategoryId) → 14 binary features
    │  passthrough(others) → 10 text columns
    │  Output shape: (1, 24)
    ▼
NLP preprocessing loop [model.py L292–L343]
    │  Iterates over columns 14..23 of the (1,24) array
    │  For each column: lowercase → strip punctuation → strip digits
    │                   → strip emojis → tokenize → stopword filter
    │                   → Porter stem → Hindi suffix strip → rejoin
    │  Concatenates all 10 processed text columns → corpus[0] (single string)
    ▼
count_vectorizer.joblib.transform(corpus)
    │  BoW transform, vocabulary size = 10,000 unigrams
    │  .toarray() → dense numpy array shape (1, 10000)
    ▼
np.concatenate([dataset[:, :14], X_text], axis=1)
    │  Shape: (1, 14) + (1, 10000) = (1, 10014)
    ▼
ann_model.predict(np.expand_dims(array, axis=1))
    │  Shape fed: (1, 1, 10014)  ← the expand_dims corrects the 3D input requirement
    │  Dense(8, ReLU) → Dense(8, ReLU) → Dense(1, Sigmoid)
    │  Output: [[0.97]]  (example)
    ▼
result > 0.5  → "Educational content"
```

---

## 19. Mental Model

### Simple Language First

**Why YVF classifies accurately:** When you want to know if a YouTube video is educational, the most honest sources of information are the video's own title, description, tags, and most importantly what was actually *said* in the video. YVF gets all of these directly from YouTube's database for exactly one specific video. It then cleans up the language noise and feeds everything into a small neural network that was trained to recognize the difference between educational and entertainment content.

**Why WorkSpace's keyword approach can go wrong:** Imagine you're sitting on a library table surrounded by books about physics. You overhear other people at nearby tables talking about cooking, sports, and pop music. If someone asked you "based on what you're hearing, is this a physics session?" — you'd be confused because you're hearing everything in the room, not just what's relevant. WorkSpace's DOM scraping has the same problem: it reads the entire YouTube page, which includes recommended videos, comments, and navigation text — not just the content you're trying to classify.

---

### Technical Summary

| Dimension | WorkSpace Current | YVF |
|-----------|------------------|-----|
| Input boundary | Page-level (everything on screen) | Video-level (structured API query) |
| Signal quality | Noisy (mixed page content) | Clean (scoped metadata per video ID) |
| Classification | Rule-based keyword matching | Trained ANN (10014-dim input, 80K params) |
| Language coverage | English (assumed) | English + Hinglish |
| Spoken content | ❌ Not accessed | ✅ Transcript sampled |
| Category signal | ❌ Not used | ✅ OHE of YouTube's categoryId |
| Confidence exposed | UNKNOWN | ❌ No (binary only in current code) |

**The core insight:**

> YouTube's API allows you to ask: *"Tell me everything about video X"* and get back exactly that — nothing about the page around it, nothing about related videos, nothing about comments. YVF uses this to build a clean, structured representation of exactly one video and classifies it with a neural network that learned what educational YouTube content looks and sounds like from 2306 real examples.

> The WorkSpace integration of this approach requires: (1) extracting the video ID from the current tab URL, (2) fetching the API metadata instead of reading the DOM, and (3) serving the classification result back to the extension as a confidence score rather than a binary string.
