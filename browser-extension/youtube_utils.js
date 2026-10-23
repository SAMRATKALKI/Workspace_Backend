/**
 * WorkSpace Layer 2: YouTube URL and Video ID Utilities
 * Robust extraction of YouTube video IDs from supported URL formats.
 */

function isValidYouTubeId(id) {
    if (!id || typeof id !== 'string') return false;
    // Standard YouTube video IDs are 11 characters (alphanumeric, -, _)
    return /^[a-zA-Z0-9_-]{11}$/.test(id);
}

/**
 * Extracts the 11-character YouTube video ID from supported YouTube URLs.
 * Returns null if the URL is not a YouTube video page (e.g. homepage, search, channel).
 *
 * Supported formats:
 * - https://www.youtube.com/watch?v=VIDEO_ID (with or without extra params like &t=...)
 * - https://m.youtube.com/watch?v=VIDEO_ID
 * - https://youtu.be/VIDEO_ID
 * - https://www.youtube.com/shorts/VIDEO_ID
 * - https://www.youtube.com/embed/VIDEO_ID
 * - https://www.youtube.com/v/VIDEO_ID
 * - https://www.youtube.com/live/VIDEO_ID
 * - https://www.youtube-nocookie.com/embed/VIDEO_ID
 *
 * Returns null for:
 * - youtube.com/
 * - youtube.com/results?search_query=...
 * - youtube.com/feed/subscriptions
 * - youtube.com/@channel
 * - non-YouTube URLs
 */
function extractYouTubeVideoId(url) {
    if (!url || typeof url !== 'string') return null;
    try {
        const parsed = new URL(url);
        const hostname = parsed.hostname.toLowerCase();

        const isYouTubeDomain = (
            hostname === 'youtube.com' ||
            hostname.endsWith('.youtube.com') ||
            hostname === 'youtube-nocookie.com' ||
            hostname.endsWith('.youtube-nocookie.com') ||
            hostname === 'youtu.be' ||
            hostname.endsWith('.youtu.be')
        );
        if (!isYouTubeDomain) return null;

        const pathname = parsed.pathname;
        const segments = pathname.split('/').filter(Boolean);

        // 1. youtu.be/VIDEO_ID
        if (hostname === 'youtu.be' || hostname.endsWith('.youtu.be')) {
            if (segments.length >= 1) {
                const candidate = segments[0];
                return isValidYouTubeId(candidate) ? candidate : null;
            }
            return null;
        }

        // 2. watch?v=VIDEO_ID (desktop and m.youtube.com)
        if (segments.length > 0 && segments[0] === 'watch') {
            const v = parsed.searchParams.get('v');
            return isValidYouTubeId(v) ? v : null;
        }

        // 3. /shorts/VIDEO_ID, /embed/VIDEO_ID, /v/VIDEO_ID, /live/VIDEO_ID
        if (segments.length >= 2) {
            const prefix = segments[0];
            if (['shorts', 'embed', 'v', 'live'].includes(prefix)) {
                const candidate = segments[1];
                return isValidYouTubeId(candidate) ? candidate : null;
            }
        }

        return null;
    } catch (e) {
        return null;
    }
}

// Export for Node.js test environment if available
if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        extractYouTubeVideoId,
        isValidYouTubeId
    };
}
