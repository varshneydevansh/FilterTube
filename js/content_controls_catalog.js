(function (global) {
    'use strict';

    const categoryOptions = [
        { label: 'Film & Animation', labelKey: 'content.category.filmAnimation', color: '#ef4444' },
        { label: 'Autos & Vehicles', labelKey: 'content.category.autosVehicles', color: '#f97316' },
        { label: 'Music', labelKey: 'content.category.music', color: '#f59e0b' },
        { label: 'Pets & Animals', labelKey: 'content.category.petsAnimals', color: '#84cc16' },
        { label: 'Sports', labelKey: 'content.category.sports', color: '#22c55e' },
        { label: 'Travel & Events', labelKey: 'content.category.travelEvents', color: '#14b8a6' },
        { label: 'Gaming', labelKey: 'content.category.gaming', color: '#0ea5e9' },
        { label: 'People & Blogs', labelKey: 'content.category.peopleBlogs', color: '#3b82f6' },
        { label: 'Comedy', labelKey: 'content.category.comedy', color: '#6366f1' },
        { label: 'Entertainment', labelKey: 'content.category.entertainment', color: '#8b5cf6' },
        { label: 'News & Politics', labelKey: 'content.category.newsPolitics', color: '#a855f7' },
        { label: 'Howto & Style', labelKey: 'content.category.howtoStyle', color: '#ec4899' },
        { label: 'Education', labelKey: 'content.category.education', color: '#f43f5e' },
        { label: 'Science & Technology', labelKey: 'content.category.scienceTechnology', color: '#64748b' },
        { label: 'Nonprofits & Activism', labelKey: 'content.category.nonprofitsActivism', color: '#10b981' }
    ];

    // Store stable base BCP-47 codes. A selected base language matches regional
    // variants from YouTube (for example `pt` matches `pt-BR`, and `zh` matches
    // `zh-Hans`). These labels describe spoken/default audio evidence, not UI or
    // subtitle translation availability.
    const languageOptions = [
        { code: 'en', label: 'English', color: '#0ea5e9' },
        { code: 'hi', label: 'Hindi', color: '#f97316' },
        { code: 'es', label: 'Spanish', color: '#ef4444' },
        { code: 'pt', label: 'Portuguese', color: '#22c55e' },
        { code: 'ar', label: 'Arabic', color: '#14b8a6' },
        { code: 'ru', label: 'Russian', color: '#6366f1' },
        { code: 'fr', label: 'French', color: '#3b82f6' },
        { code: 'de', label: 'German', color: '#64748b' },
        { code: 'ja', label: 'Japanese', color: '#ec4899' },
        { code: 'ko', label: 'Korean', color: '#8b5cf6' },
        { code: 'zh', label: 'Chinese', color: '#f43f5e' },
        { code: 'id', label: 'Indonesian', color: '#10b981' },
        { code: 'tr', label: 'Turkish', color: '#f59e0b' },
        { code: 'vi', label: 'Vietnamese', color: '#84cc16' },
        { code: 'th', label: 'Thai', color: '#a855f7' },
        { code: 'fil', label: 'Filipino', color: '#06b6d4' },
        { code: 'it', label: 'Italian', color: '#fb7185' },
        { code: 'pl', label: 'Polish', color: '#60a5fa' },
        { code: 'nl', label: 'Dutch', color: '#2dd4bf' },
        { code: 'uk', label: 'Ukrainian', color: '#fbbf24' },
        { code: 'bn', label: 'Bengali', color: '#c084fc' },
        { code: 'pa', label: 'Punjabi', color: '#fb923c' },
        { code: 'ta', label: 'Tamil', color: '#34d399' },
        { code: 'te', label: 'Telugu', color: '#818cf8' },
        { code: 'mr', label: 'Marathi', color: '#f472b6' },
        { code: 'gu', label: 'Gujarati', color: '#a3e635' },
        { code: 'ml', label: 'Malayalam', color: '#38bdf8' },
        { code: 'kn', label: 'Kannada', color: '#f87171' },
        { code: 'ur', label: 'Urdu', color: '#4ade80' },
        { code: 'fa', label: 'Persian', color: '#a78bfa' },
        { code: 'he', label: 'Hebrew', color: '#22d3ee' },
        { code: 'sw', label: 'Swahili', color: '#eab308' }
    ];

    // control: the short key "What Uljhan tried today" (js/shared/hidden_log.js controlFromReason) uses
    // to name a control and find its row (data-ft-control) on the Content Controls page.
    const groups = [
        {
            id: 'core',
            title: 'Core',
            accentColor: '#C0392B',
            controls: [
                {
                    key: 'hideShorts',
                    control: 'clips',
                    title: 'Hide Clips',
                    description: 'Remove all short videos from feed'
                },
                {
                    key: 'hideHomeFeed',
                    control: 'homeFeed',
                    title: 'Hide Homepage Feed',
                    description: 'Hide the Home feed grid'
                },
                {
                    key: 'hideComments',
                    control: 'comments',
                    title: 'Hide All Comments',
                    description: 'Remove comment sections entirely'
                }
            ]
        },
        {
            id: 'feed',
            title: 'Feeds',
            accentColor: '#2F7A63',
            controls: [
                {
                    key: 'hideSponsoredCards',
                    title: 'Send adverts to The Void',
                    description: 'On by default. Filter advert data on Main and Kids. Desktop videos keep the site’s own controls; Content-only playback can choose the main-video source when needed.'
                },
                {
                    key: 'hidePlayables',
                    control: 'playables',
                    title: 'Hide Playables',
                    description: 'Hide Playables shelves, game cards, and navigation entries'
                },
                {
                    key: 'hidePlaylistCards',
                    control: 'playlistCards',
                    title: 'Hide Playlist cards',
                    description: 'Remove playlist cards everywhere'
                },
                {
                    key: 'hideMembersOnly',
                    control: 'membersOnly',
                    title: 'Hide Members-only videos',
                    description: 'Hide videos marked with the Members-only badge across feeds and watch'
                },
                {
                    key: 'hideAiLabelled',
                    title: 'Skip AI-labelled videos',
                    description: 'Hide or skip videos the platform labels as altered or synthetic content'
                },
                {
                    key: 'hideMixPlaylists',
                    control: 'mixes',
                    title: 'Hide Auto playlists and radio',
                    description: 'Hide auto playlist and radio playlist items'
                },
                {
                    key: 'showQuickBlockButton',
                    title: 'Quick Block button',
                    description: 'Show a hover button on cards for one-tap blocking of all channels on that card'
                },
                {
                    key: 'showBlockMenuItem',
                    title: '3 Dot Block menu item',
                    description: 'Show FilterTube’s Block/Filter All entry in the site’s 3-dot menus'
                }
            ]
        },
        {
            id: 'watch',
            title: 'Watch page',
            accentColor: '#7C3AED',
            controls: [
                {
                    key: 'hideVideoSidebar',
                    title: 'Hide Video Sidebar',
                    description: 'Hide the right sidebar on watch pages'
                },
                {
                    key: 'hideRecommended',
                    title: 'Hide Recommended (Related Videos)',
                    description: 'Hide Related / Recommended videos'
                },
                {
                    key: 'hideLiveChat',
                    title: 'Hide Live Chat',
                    description: 'Hide live chat panel on live streams'
                },
                {
                    key: 'hideWatchPlaylistPanel',
                    title: 'Hide Watch Playlist panel',
                    description: 'Hide the playlist panel on watch pages'
                }
            ]
        },
        {
            id: 'video_info',
            title: 'Video info',
            accentColor: '#0EA5E9',
            controls: [
                {
                    key: 'hideVideoInfo',
                    title: 'Hide Video Info',
                    description: 'Hide video info sections \n(buttons, channel, description)'
                },
                {
                    key: 'hideVideoButtonsBar',
                    title: 'Hide Video Buttons Bar',
                    description: 'Hide like/share/etc button row'
                },
                {
                    key: 'hideAskButton',
                    title: 'Hide Ask button',
                    description: 'Hide the "Ask" button'
                },
                {
                    key: 'hideVideoChannelRow',
                    title: 'Hide Channel row',
                    description: 'Hide channel info + follow section'
                },
                {
                    key: 'hideVideoDescription',
                    title: 'Hide Video Description',
                    description: 'Hide the video description section'
                },
                {
                    key: 'hideMerchTicketsOffers',
                    title: 'Hide Merch, Tickets, Offers',
                    description: 'Hide promotional modules under the video'
                }
            ]
        },
        {
            id: 'player',
            title: 'Player',
            accentColor: '#F97316',
            controls: [
                {
                    key: 'hideEndscreenVideowall',
                    title: 'Hide End Screen Videowall',
                    description: 'Hide endscreen videowall / suggested video grid'
                },
                {
                    key: 'hideEndscreenCards',
                    title: 'Hide End Screen Cards',
                    description: 'Hide endscreen cards (end-card overlays)'
                },
                {
                    key: 'disableAutoplay',
                    title: 'Disable Autoplay',
                    description: 'Disable or suppress autoplay UI'
                },
                {
                    key: 'skipBlockedAutoplay',
                    title: 'Skip blocked autoplay videos',
                    description: 'When autoplay reaches a video your rules block, continue to the next allowed video (up to 3 tries)'
                },
                {
                    key: 'quietBlocking',
                    title: 'Quiet blocking',
                    description: 'Blocked videos show a plain “not available” screen instead of the FilterTube notice'
                },
                {
                    key: 'contentOnlyPlayback',
                    title: 'Content-only playback (Experimental)',
                    description: 'On by default with advert filtering. Choose a main-video source automatically when needed on desktop, keeping the site’s controls and playlist. If playback has trouble, turn off and reload the video.'
                },
                {
                    key: 'alwaysUseOriginalAudio',
                    title: 'Always Use Original Audio (Experimental)',
                    description: 'Prefer the creator\'s original audio track instead of an automatic dub'
                },
                {
                    key: 'disableAnnotations',
                    title: 'Disable Annotations',
                    description: 'Hide legacy annotation overlays'
                }
            ]
        },
        {
            id: 'navigation',
            title: 'Navigation',
            accentColor: '#64748B',
            controls: [
                {
                    key: 'hideTopHeader',
                    title: 'Hide Top Header',
                    description: 'Hide the top masthead/header'
                },
                {
                    key: 'hideNotificationBell',
                    title: 'Hide Notification Bell',
                    description: 'Hide the notifications button'
                },
                {
                    key: 'hideExploreTrending',
                    title: 'Hide Explore and Popular',
                    description: 'Hide Explore/Popular entries and pages'
                },
                {
                    key: 'hideMoreFromYouTube',
                    title: 'Hide More from the video service',
                    description: 'Hide the “More from the video service” guide section'
                },
                {
                    key: 'hideSubscriptions',
                    title: 'Hide Following',
                    description: 'Hide the followed channels page and nav entry'
                }
            ]
        },
        {
            id: 'search',
            title: 'Search',
            accentColor: '#10B981',
            controls: [
                {
                    key: 'hideSearchShelves',
                    title: 'Hide Irrelevant Search Results',
                    description: 'Hide non-video shelves like “People also search for”'
                }
            ]
        }
    ];

    function getCatalog() {
        return groups.map(group => ({
            ...group,
            controls: Array.isArray(group.controls) ? [...group.controls] : []
        }));
    }

    function getAllControls() {
        return groups.flatMap(group => group.controls || []).map(control => ({ ...control }));
    }

    function getControlByKey(key) {
        if (!key) return null;
        return getAllControls().find(control => control.key === key) || null;
    }

    function getCategoryOptions() {
        return categoryOptions.map(option => ({ ...option }));
    }

    function getLanguageOptions() {
        return languageOptions.map(option => ({ ...option }));
    }

    global.FilterTubeContentControlsCatalog = {
        getCatalog,
        getAllControls,
        getControlByKey,
        getCategoryOptions,
        getLanguageOptions
    };
})(typeof window !== 'undefined' ? window : this);
