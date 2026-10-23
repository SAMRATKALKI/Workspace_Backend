const { extractYouTubeVideoId } = require('./youtube_utils');

const testCases = [
    // Standard watch URL
    ['https://www.youtube.com/watch?v=dMG_ROukJ0w', 'dMG_ROukJ0w', 'watch URL'],
    // Watch URL with timestamp & query parameters
    ['https://www.youtube.com/watch?v=k7RM-ot2NWY&t=365s', 'k7RM-ot2NWY', 'watch URL with timestamp'],
    ['https://www.youtube.com/watch?feature=shared&v=AxRZJLeW5oc', 'AxRZJLeW5oc', 'watch URL with feature param'],
    // Mobile watch URL
    ['https://m.youtube.com/watch?v=dMG_ROukJ0w', 'dMG_ROukJ0w', 'mobile watch URL'],
    // youtu.be short link
    ['https://youtu.be/IHzfpfirE8w', 'IHzfpfirE8w', 'youtu.be URL'],
    ['https://youtu.be/IHzfpfirE8w?t=10', 'IHzfpfirE8w', 'youtu.be with query param'],
    // Shorts
    ['https://www.youtube.com/shorts/IHzfpfirE8w', 'IHzfpfirE8w', 'shorts URL'],
    // Embed
    ['https://www.youtube.com/embed/dMG_ROukJ0w', 'dMG_ROukJ0w', 'embed URL'],
    // Live
    ['https://www.youtube.com/live/dMG_ROukJ0w', 'dMG_ROukJ0w', 'live URL'],
    // v
    ['https://www.youtube.com/v/dMG_ROukJ0w', 'dMG_ROukJ0w', 'v URL'],
    // nocookie embed
    ['https://www.youtube-nocookie.com/embed/dMG_ROukJ0w', 'dMG_ROukJ0w', 'nocookie embed URL'],

    // Negative tests: non-video pages must return null
    ['https://www.youtube.com/', null, 'YouTube homepage'],
    ['https://www.youtube.com/results?search_query=programming+tutorials', null, 'YouTube search results'],
    ['https://www.youtube.com/feed/subscriptions', null, 'YouTube subscriptions feed'],
    ['https://www.youtube.com/feed/trending', null, 'YouTube trending feed'],
    ['https://www.youtube.com/@veritasium', null, 'YouTube channel @ handle'],
    ['https://www.youtube.com/channel/UCvjgXvBlbQiydffZU7m1_aw', null, 'YouTube channel ID path'],
    ['https://google.com/watch?v=dMG_ROukJ0w', null, 'Non-YouTube domain'],
    ['', null, 'Empty string'],
    [null, null, 'Null URL']
];

let failed = 0;
console.log('Running YouTube Video ID Extractor Tests...\n');

for (const [url, expected, description] of testCases) {
    const actual = extractYouTubeVideoId(url);
    if (actual !== expected) {
        console.error(`❌ FAIL: [${description}] url=${url} expected=${expected} got=${actual}`);
        failed++;
    } else {
        console.log(`✅ PASS: [${description}] -> ${actual}`);
    }
}

console.log(`\nResults: ${testCases.length - failed}/${testCases.length} tests passed.`);
if (failed > 0) {
    process.exit(1);
} else {
    console.log('🎉 All YouTube extractor tests passed successfully!');
}
