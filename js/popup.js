/**
 * Popup script for FilterTube extension (REFACTORED)
 * 
 * This script uses centralized StateManager and RenderEngine
 * to eliminate code duplication and improve maintainability.
 */

function popupUiText(key, fallback, values = {}) {
    const interpolateFallback = () => String(fallback).replace(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g, (match, name) =>
        Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : match);
    try {
        const translated = window.FilterTubeUiLocalization?.text?.(key, values);
        return typeof translated === 'string' && translated ? translated : interpolateFallback();
    } catch (_) {
        return interpolateFallback();
    }
}

function popupLanguageChoiceLabel(languageName, languageCode, selected) {
    const selectionState = selected
        ? popupUiText('popup.selected', 'selected')
        : popupUiText('popup.notSelected', 'not selected');
    return popupUiText(
        'popup.languageChoiceLabel',
        '{language} ({code}), {selectionState}',
        {
            language: languageName,
            code: String(languageCode || '').toUpperCase(),
            selectionState
        }
    );
}

function popupChannelErrorText(error) {
    const message = typeof error === 'string' ? error.trim() : '';
    const knownErrors = {
        'Profile is locked': ['popup.channel.profileLocked', 'Profile is locked'],
        'Invalid format. Use @handle, Channel ID, legacy c/ChannelName': [
            'popup.channel.invalidKidsFormat', 'Invalid format. Use @handle, Channel ID, legacy c/ChannelName'
        ],
        'Invalid format. Use @handle, Channel ID, legacy c/ChannelName, or YouTube URL': [
            'popup.channel.invalidFormat',
            'Invalid format. Use @handle, Channel ID, legacy c/ChannelName, or a channel URL'
        ],
        'Channel already exists': ['popup.channel.alreadyExists', 'Channel already exists'],
        'Failed to add Kids channel': ['popup.channel.kidsAddFailed', 'Failed to add Kids channel'],
        'Connection to background failed': ['popup.channel.connectionFailed', 'Connection to background failed'],
        'Unknown error': ['popup.channel.unknownError', 'Unknown error']
    };
    const known = knownErrors[message];
    if (known) return popupUiText(known[0], known[1]);
    if (!message) return popupUiText('popup.channel.addFailed', 'Failed to add channel');
    return popupUiText('popup.channel.addError', 'Failed to add channel: {error}', { error: message });
}

// Initialize tabs for the popup
function initializePopupFiltersTabs() {
    const container = document.getElementById('popupFiltersTabsContainer');
    if (!container) return;

    // Create Keywords tab content
    const keywordsContent = document.createElement('div');
    keywordsContent.innerHTML = `
        <div class="input-group">
            <div class="search-row">
                <input type="text" id="searchKeywordsPopup" class="text-input search-input" placeholder="Search keywords..." data-ft-i18n-placeholder="popup.searchKeywords" />
            </div>

            <div class="add-keyword-row">
                <input type="text" id="newKeywordInput" class="text-input" placeholder="Add keyword..." data-ft-i18n-placeholder="popup.addKeywordPlaceholder" />
                <button id="addKeywordBtn" class="btn btn-small btn-primary" data-ft-i18n="popup.addRule">Add</button>
            </div>

            <div id="keywordList" class="keyword-list">
                <div class="empty-state" data-ft-i18n="popup.noKeywords">No keywords added</div>
            </div>
        </div>
    `;

    // Create Channels tab content
    const channelsContent = document.createElement('div');
    channelsContent.innerHTML = `
        <div class="input-group">
            <div class="search-row">
                <input type="text" id="searchChannelsPopup" class="text-input search-input" placeholder="Search channels..." data-ft-i18n-placeholder="popup.searchChannels" />
            </div>

            <div class="add-keyword-row">
                <input type="text" id="channelInput" class="text-input" placeholder="Add @handle, Channel ID.. or c/ChannelName" data-ft-i18n-placeholder="popup.channelInput" />
                <button id="addChannelBtn" class="btn btn-small btn-primary" data-ft-i18n="popup.addRule">Add</button>
            </div>

            <div id="channelList" class="keyword-list">
                <div class="empty-state" data-ft-i18n="popup.noChannels">No channels added</div>
            </div>
        </div>
    `;

    // Create Content tab content
    const contentTab = document.createElement('div');

    const contentSearchRow = document.createElement('div');
    contentSearchRow.className = 'search-row';

    const contentControlsSearch = document.createElement('input');
    contentControlsSearch.type = 'text';
    contentControlsSearch.id = 'searchContentControlsPopup';
    contentControlsSearch.className = 'text-input search-input';
    contentControlsSearch.placeholder = 'Search content controls...';
    contentControlsSearch.setAttribute('data-ft-i18n-placeholder', 'popup.searchContentControls');

    contentSearchRow.appendChild(contentControlsSearch);
    contentTab.appendChild(contentSearchRow);

    const catalog = window.FilterTubeContentControlsCatalog?.getCatalog?.() || [];
    const categoryOptions = window.FilterTubeContentControlsCatalog?.getCategoryOptions?.() || [];
    const languageOptions = window.FilterTubeContentControlsCatalog?.getLanguageOptions?.() || [];
    function popupTaxonomyDisplayLabel(option) {
        if (option?.labelKey) return popupUiText(option.labelKey, option.label);
        if (option?.code && typeof Intl?.DisplayNames === 'function') {
            try {
                const locale = window.FilterTubeUiLocalization?.locale || 'en';
                const fallbackLocales = { arz: 'ar', apc: 'ar', apd: 'ar', 'wuu-Hans': 'zh-Hans', 'pa-Arab': 'ur', bho: 'hi', fil: 'id' };
                const displayNames = new Intl.DisplayNames([locale], { type: 'language' });
                let label = displayNames.of(option.code);
                const englishLabel = locale === 'en'
                    ? label
                    : new Intl.DisplayNames(['en'], { type: 'language' }).of(option.code);
                const fallbackLocale = fallbackLocales[locale];
                if (fallbackLocale && (!label || label === option.code || label === englishLabel)) {
                    label = new Intl.DisplayNames([fallbackLocale], { type: 'language' }).of(option.code) || label;
                }
                if (typeof label === 'string' && label.trim()) return label;
            } catch (_) {
                // Keep the English catalog label when the browser lacks this language display name.
            }
        }
        return option?.label || '';
    }
    const popupCategoryDisplayLabel = value => {
        const option = categoryOptions.find(item => item.label.toLowerCase() === String(value || '').trim().toLowerCase());
        return option ? popupTaxonomyDisplayLabel(option) : value;
    };
    const popupLanguageDisplayLabel = code => {
        const option = languageOptions.find(item => item.code === code);
        return option ? popupTaxonomyDisplayLabel(option) : code.toUpperCase();
    };
    let feedRowsContainer = null;
    let feedGroupElement = null;

    function hexToRgba(hex, alpha) {
        if (!hex || typeof hex !== 'string') return '';
        const sanitized = hex.replace('#', '');
        const bigint = parseInt(sanitized.length === 3
            ? sanitized.split('').map(ch => ch + ch).join('')
            : sanitized, 16);
        if (Number.isNaN(bigint)) return '';
        const r = (bigint >> 16) & 255;
        const g = (bigint >> 8) & 255;
        const b = bigint & 255;
        return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }

    function applyControlGroupTheme(groupEl, accentColor) {
        if (!groupEl || !accentColor) return;
        groupEl.style.setProperty('--ft-control-accent', accentColor);
        groupEl.style.setProperty('--ft-control-accent-border', hexToRgba(accentColor, 0.35));
        groupEl.style.setProperty('--ft-control-accent-bg', hexToRgba(accentColor, 0.08));
        groupEl.style.setProperty('--ft-control-accent-row-border', hexToRgba(accentColor, 0.28));
        groupEl.style.setProperty('--ft-control-accent-row-bg', hexToRgba(accentColor, 0.08));
        groupEl.style.setProperty('--ft-control-accent-row-hover-bg', hexToRgba(accentColor, 0.14));
    }

    catalog.forEach(group => {
        const groupEl = document.createElement('div');
        groupEl.setAttribute('data-ft-control-group', 'true');
        groupEl.setAttribute('data-ft-group-title', group?.title || '');
        groupEl.setAttribute('data-ft-group-id', group?.id || '');
        groupEl.className = 'content-control-group';
        applyControlGroupTheme(groupEl, group?.accentColor);

        const headerEl = document.createElement('div');
        headerEl.className = 'content-control-group__header';

        const titleEl = document.createElement('div');
        titleEl.className = 'content-control-group__title';
        titleEl.textContent = group?.title || '';
        if (group?.id) titleEl.setAttribute('data-ft-i18n', `controls.group.${group.id}`);

        headerEl.appendChild(titleEl);
        groupEl.appendChild(headerEl);

        const rowsContainer = document.createElement('div');
        rowsContainer.className = 'content-control-group__rows';

        if (group?.id === 'feed') {
            feedRowsContainer = rowsContainer;
            feedGroupElement = groupEl;
        }

        (group.controls || []).forEach(control => {
            const row = document.createElement('div');
            row.className = 'toggle-row';
            row.setAttribute('data-ft-control-row', 'true');
            row.setAttribute('data-ft-search', `${control.title || ''} ${control.description || ''}`.toLowerCase());

            const label = document.createElement('label');
            const checkboxId = `popupSetting_${control.key}`;
            label.setAttribute('for', checkboxId);
            label.className = 'toggle-label';
            label.innerHTML = `
                <span class="toggle-title" data-ft-i18n="controls.title.${control.key}">${control.title || ''}</span>
            `;

            const switchLabel = document.createElement('label');
            switchLabel.className = 'switch';

            const input = document.createElement('input');
            input.type = 'checkbox';
            input.id = checkboxId;
            input.setAttribute('data-ft-setting', control.key);

            const slider = document.createElement('span');
            slider.className = 'slider round';

            switchLabel.appendChild(input);
            switchLabel.appendChild(slider);

            row.appendChild(label);
            row.appendChild(switchLabel);
            rowsContainer.appendChild(row);
        });

        groupEl.appendChild(rowsContainer);
        contentTab.appendChild(groupEl);
    });

    const categoryGroup = document.createElement('div');
    categoryGroup.className = 'content-control-group category-filters-section popup-category-filters-section';
    categoryGroup.setAttribute('data-ft-control-group', 'true');
    categoryGroup.setAttribute('data-ft-group-title', 'Category Filters');
    categoryGroup.setAttribute('data-ft-group-id', 'category');
    applyControlGroupTheme(categoryGroup, '#E879F9');

    const categoryHeader = document.createElement('div');
    categoryHeader.className = 'content-control-group__header';

    const categoryHeaderTitle = document.createElement('div');
    categoryHeaderTitle.className = 'content-control-group__title';
    categoryHeaderTitle.textContent = 'Category Filters';
    categoryHeaderTitle.setAttribute('data-ft-i18n', 'popup.categoryFilters');
    categoryHeader.appendChild(categoryHeaderTitle);
    categoryGroup.appendChild(categoryHeader);

    const categoryRows = document.createElement('div');
    categoryRows.className = 'content-control-group__rows';

    const categoryRow = document.createElement('div');
    categoryRow.className = 'toggle-row popup-category-row';
    categoryRow.setAttribute('data-ft-control-row', 'true');
    categoryRow.setAttribute('data-ft-search', 'category filter official youtube categories');

    const categoryInfo = document.createElement('div');
    categoryInfo.className = 'toggle-info';

    const categoryTitle = document.createElement('div');
    categoryTitle.className = 'toggle-title';
    categoryTitle.textContent = 'Category Filter';
    categoryTitle.setAttribute('data-ft-i18n', 'popup.categoryFilter');

    const categoryDescription = document.createElement('div');
    categoryDescription.className = 'toggle-desc';
    categoryDescription.textContent = 'Uses official categories independently of Blocklist or Whitelist mode.';
    categoryDescription.setAttribute('data-ft-i18n', 'popup.categoryDescription');

    categoryInfo.appendChild(categoryTitle);
    categoryInfo.appendChild(categoryDescription);

    const categoryControls = document.createElement('div');
    categoryControls.className = 'ft-category-controls popup-category-controls';

    const categoryMode = document.createElement('select');
    categoryMode.id = 'popupCategoryFilter_mode';
    categoryMode.className = 'select-input';
    categoryMode.innerHTML = `
        <option value="block" data-ft-i18n="popup.blockSelected">Block selected</option>
        <option value="allow" data-ft-i18n="popup.allowOnlySelected">Allow only selected</option>
    `;

    const categoryToggle = document.createElement('label');
    categoryToggle.className = 'switch';

    const categoryEnabled = document.createElement('input');
    categoryEnabled.type = 'checkbox';
    categoryEnabled.id = 'popupCategoryFilter_enabled';

    const categorySlider = document.createElement('span');
    categorySlider.className = 'slider round';

    categoryToggle.appendChild(categoryEnabled);
    categoryToggle.appendChild(categorySlider);
    categoryControls.appendChild(categoryMode);
    categoryControls.appendChild(categoryToggle);
    categoryRow.appendChild(categoryInfo);
    categoryRow.appendChild(categoryControls);
    categoryRows.appendChild(categoryRow);

    const categoryPanel = document.createElement('div');
    categoryPanel.className = 'ft-category-panel popup-category-panel';

    const categorySearch = document.createElement('input');
    categorySearch.type = 'text';
    categorySearch.id = 'popupCategoryFilter_search';
    categorySearch.className = 'text-input search-input ft-category-search';
    categorySearch.placeholder = 'Search categories...';
    categorySearch.setAttribute('data-ft-i18n-placeholder', 'popup.searchCategories');
    categoryPanel.appendChild(categorySearch);

    const categorySelectionBar = document.createElement('div');
    categorySelectionBar.className = 'ft-category-selection-bar';

    const categorySelectionCount = document.createElement('span');
    categorySelectionCount.className = 'ft-category-selection-count';
    categorySelectionCount.setAttribute('aria-live', 'polite');

    const categoryClear = document.createElement('button');
    categoryClear.type = 'button';
    categoryClear.className = 'ft-category-clear';
    categoryClear.textContent = 'Clear';
    categoryClear.setAttribute('data-ft-i18n', 'popup.clear');

    categorySelectionBar.appendChild(categorySelectionCount);
    categorySelectionBar.appendChild(categoryClear);
    categoryPanel.appendChild(categorySelectionBar);

    const categoryList = document.createElement('div');
    categoryList.id = 'popupCategoryFilter_list';
    categoryList.className = 'ft-category-options';
    categoryPanel.appendChild(categoryList);

    const categoryManage = document.createElement('button');
    categoryManage.type = 'button';
    categoryManage.className = 'video-filters-manage';
    categoryManage.textContent = 'Open full Category Filters';
    categoryManage.setAttribute('data-ft-i18n', 'popup.openCategories');
    categoryPanel.appendChild(categoryManage);

    categoryRows.appendChild(categoryPanel);
    categoryGroup.appendChild(categoryRows);
    if (feedGroupElement) {
        contentTab.insertBefore(categoryGroup, feedGroupElement);
    } else {
        contentTab.appendChild(categoryGroup);
    }

    let popupCategorySelected = [];
    let popupCategoryProfileType = 'main';
    let isApplyingPopupCategory = false;
    let popupCategorySaveTimer = 0;

    function normalizePopupCategorySelection(values) {
        const seen = new Set();
        return (Array.isArray(values) ? values : []).map(value => String(value || '').trim()).filter(value => {
            const key = value.toLowerCase();
            if (!key || seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    }

    function updatePopupCategorySummary() {
        const count = popupCategorySelected.length;
        const mode = categoryMode.value === 'allow'
            ? popupUiText('popup.allowed', 'Allowed') : popupUiText('popup.blocked', 'Blocked');
        categorySelectionCount.textContent = count === 0
            ? popupUiText('popup.noCategories', 'No categories selected. The filter is inactive.')
            : `${mode}: ${popupCategorySelected.map(popupCategoryDisplayLabel).join(', ')}`;
        categoryClear.disabled = count === 0;
        categoryMode.disabled = !categoryEnabled.checked;
        categoryPanel.style.display = categoryEnabled.checked ? 'block' : 'none';
    }

    function renderPopupCategoryList() {
        const needle = categorySearch.value.trim().toLowerCase();
        const selectedKeys = new Set(popupCategorySelected.map(value => value.toLowerCase()));
        categoryList.innerHTML = '';

        categoryOptions.filter(option => !needle || option.label.toLowerCase().includes(needle)
            || popupTaxonomyDisplayLabel(option).toLowerCase().includes(needle)).forEach(option => {
            const active = selectedKeys.has(option.label.toLowerCase());
            const displayLabel = popupTaxonomyDisplayLabel(option);
            const pill = document.createElement('button');
            pill.type = 'button';
            pill.className = 'ft-category-pill';
            pill.classList.toggle('active', active);
            pill.setAttribute('aria-pressed', active ? 'true' : 'false');
            pill.setAttribute('aria-label', `${displayLabel}, ${active
                ? popupUiText('popup.selected', 'selected') : popupUiText('popup.notSelected', 'not selected')}`);
            pill.style.setProperty('--ft-category-color', option.color);
            pill.style.setProperty('--ft-category-color-bg', hexToRgba(option.color, 0.10));
            pill.style.setProperty('--ft-category-color-border', hexToRgba(option.color, 0.45));
            pill.style.setProperty('--ft-category-color-bg-active', hexToRgba(option.color, 0.18));

            const swatch = document.createElement('span');
            swatch.className = 'ft-category-swatch';
            const label = document.createElement('span');
            label.className = 'ft-category-label';
            label.textContent = displayLabel;
            const selectionMark = document.createElement('span');
            selectionMark.className = 'ft-category-selection-mark';
            selectionMark.setAttribute('aria-hidden', 'true');
            selectionMark.textContent = '✓';
            pill.appendChild(swatch);
            pill.appendChild(label);
            pill.appendChild(selectionMark);

            pill.addEventListener('click', () => {
                const key = option.label.toLowerCase();
                const nextKeys = new Set(popupCategorySelected.map(value => value.toLowerCase()));
                if (nextKeys.has(key)) {
                    popupCategorySelected = popupCategorySelected.filter(value => value.toLowerCase() !== key);
                } else {
                    popupCategorySelected = [...popupCategorySelected, option.label];
                }
                renderPopupCategoryList();
                updatePopupCategorySummary();
                schedulePopupCategorySave();
            });
            categoryList.appendChild(pill);
        });
    }

    function applyPopupCategoryFilters(categoryFilters = {}, profileType = 'main') {
        isApplyingPopupCategory = true;
        popupCategoryProfileType = profileType === 'kids' ? 'kids' : 'main';
        categoryEnabled.checked = !!categoryFilters.enabled;
        categoryMode.value = categoryFilters.mode === 'allow' ? 'allow' : 'block';
        popupCategorySelected = normalizePopupCategorySelection(categoryFilters.selected || []);
        renderPopupCategoryList();
        updatePopupCategorySummary();
        isApplyingPopupCategory = false;
    }

    function savePopupCategoryFilters() {
        if (isApplyingPopupCategory) return;
        const next = {
            enabled: categoryEnabled.checked,
            mode: categoryMode.value === 'allow' ? 'allow' : 'block',
            selected: normalizePopupCategorySelection(popupCategorySelected)
        };
        return popupCategoryProfileType === 'kids'
            ? StateManager.updateKidsCategoryFilters(next)
            : StateManager.updateCategoryFilters(next);
    }

    function schedulePopupCategorySave() {
        if (isApplyingPopupCategory) return;
        if (popupCategorySaveTimer) clearTimeout(popupCategorySaveTimer);
        popupCategorySaveTimer = setTimeout(() => {
            popupCategorySaveTimer = 0;
            savePopupCategoryFilters();
        }, 180);
    }

    const languageGroup = document.createElement('div');
    languageGroup.className = 'content-control-group category-filters-section popup-category-filters-section popup-language-filters-section';
    languageGroup.setAttribute('data-ft-control-group', 'true');
    languageGroup.setAttribute('data-ft-group-title', 'Language Filters');
    languageGroup.innerHTML = `
        <div class="content-control-group__header"><div class="content-control-group__title"><span data-ft-i18n="popup.languageFilters">Language Filters</span> <span class="ft-experimental-badge" data-ft-i18n="popup.experimental">Experimental</span></div></div>
        <div class="content-control-group__rows">
            <div class="toggle-row popup-category-row">
                <div class="toggle-info"><div class="toggle-title" data-ft-i18n="popup.spokenLanguage">Spoken Language</div><div class="toggle-desc" data-ft-i18n="popup.languageDescription">Uses original/default audio evidence; auto-dubbed alternatives do not change the source language.</div></div>
                <div class="ft-category-controls popup-category-controls"><select id="popupLanguageFilter_mode" class="select-input"><option value="block" data-ft-i18n="popup.blockSelected">Block selected</option><option value="allow" data-ft-i18n="popup.allowOnlySelected">Allow only selected</option></select><label class="switch"><input id="popupLanguageFilter_enabled" type="checkbox"><span class="slider round"></span></label></div>
            </div>
            <div id="popupLanguageFilter_panel" class="language-filter-picker popup-language-filter-picker" style="display: none;">
                <input id="popupLanguageFilter_search" type="text" class="text-input search-input ft-category-search" placeholder="Search languages..." data-ft-i18n-placeholder="popup.searchLanguages">
                <div class="ft-category-selection-bar"><span id="popupLanguageFilter_count" class="ft-category-selection-count" aria-live="polite"></span><button id="popupLanguageFilter_clear" type="button" class="ft-category-clear" data-ft-i18n="popup.clear">Clear</button></div>
                <div id="popupLanguageFilter_list" class="ft-category-options"></div>
                <button id="popupLanguageFilter_manage" type="button" class="video-filters-manage" data-ft-i18n="popup.openLanguages">Open full Language Filters</button>
            </div>
        </div>`;
    // Keep the experimental language picker at the end of Content Controls.
    contentTab.appendChild(languageGroup);

    const languageEnabled = languageGroup.querySelector('#popupLanguageFilter_enabled');
    const languageMode = languageGroup.querySelector('#popupLanguageFilter_mode');
    const languagePanel = languageGroup.querySelector('#popupLanguageFilter_panel');
    const languageSearch = languageGroup.querySelector('#popupLanguageFilter_search');
    const languageList = languageGroup.querySelector('#popupLanguageFilter_list');
    const languageCount = languageGroup.querySelector('#popupLanguageFilter_count');
    const languageClear = languageGroup.querySelector('#popupLanguageFilter_clear');
    let popupLanguageSelected = [];
    let isApplyingPopupLanguage = false;
    let popupLanguageSaveTimer = 0;
    const normalizePopupLanguageSelection = values => normalizePopupCategorySelection(values)
        .map(value => value.toLowerCase().replace(/_/g, '-').split('-')[0]);

    function updatePopupLanguageSummary() {
        const modeLabel = languageMode.value === 'allow'
            ? popupUiText('popup.allowed', 'Allowed') : popupUiText('popup.blocked', 'Blocked');
        languageCount.textContent = popupLanguageSelected.length
            ? `${modeLabel}: ${popupLanguageSelected.map(popupLanguageDisplayLabel).join(', ')}`
            : popupUiText('popup.noLanguages', 'No languages selected. The filter is inactive.');
        languageClear.disabled = popupLanguageSelected.length === 0;
        languageMode.disabled = !languageEnabled.checked;
        languagePanel.style.display = languageEnabled.checked ? 'block' : 'none';
        languageGroup.setAttribute('data-filtertube-filter-enabled', languageEnabled.checked ? 'true' : 'false');
    }

    function renderPopupLanguageList() {
        const needle = languageSearch.value.trim().toLowerCase();
        const selected = new Set(popupLanguageSelected);
        languageList.innerHTML = '';
        languageOptions.filter(option => !needle || option.label.toLowerCase().includes(needle)
            || popupTaxonomyDisplayLabel(option).toLowerCase().includes(needle) || option.code.includes(needle)).forEach(option => {
            const active = selected.has(option.code);
            const displayLabel = popupTaxonomyDisplayLabel(option);
            const pill = document.createElement('button');
            pill.type = 'button';
            pill.className = `ft-category-pill${active ? ' active' : ''}`;
            pill.setAttribute('aria-pressed', active ? 'true' : 'false');
            pill.setAttribute('aria-label', popupLanguageChoiceLabel(displayLabel, option.code, active));
            pill.style.setProperty('--ft-category-color', option.color || '#3b82f6');
            const swatch = document.createElement('span');
            swatch.className = 'ft-category-swatch';
            const label = document.createElement('span');
            label.className = 'ft-category-label';
            label.textContent = `${displayLabel} · ${option.code.toUpperCase()}`;
            const mark = document.createElement('span');
            mark.className = 'ft-category-selection-mark';
            mark.textContent = '✓';
            pill.append(swatch, label, mark);
            pill.addEventListener('click', () => {
                popupLanguageSelected = active ? popupLanguageSelected.filter(code => code !== option.code) : [...popupLanguageSelected, option.code];
                renderPopupLanguageList();
                updatePopupLanguageSummary();
                schedulePopupLanguageSave();
            });
            languageList.appendChild(pill);
        });
    }

    window.addEventListener('filtertube-ui-locale-changed', () => {
        renderPopupCategoryList();
        updatePopupCategorySummary();
        renderPopupLanguageList();
        updatePopupLanguageSummary();
    });

    function applyPopupLanguageFilters(filters = {}, profileType = 'main') {
        languageGroup.style.display = profileType === 'kids' ? 'none' : '';
        if (profileType === 'kids') return;
        isApplyingPopupLanguage = true;
        languageEnabled.checked = filters.enabled === true;
        languageMode.value = filters.mode === 'allow' ? 'allow' : 'block';
        popupLanguageSelected = normalizePopupLanguageSelection(filters.selected || []);
        renderPopupLanguageList();
        updatePopupLanguageSummary();
        isApplyingPopupLanguage = false;
    }

    function schedulePopupLanguageSave() {
        if (isApplyingPopupLanguage) return;
        if (popupLanguageSaveTimer) clearTimeout(popupLanguageSaveTimer);
        popupLanguageSaveTimer = setTimeout(() => {
            popupLanguageSaveTimer = 0;
            StateManager.updateLanguageFilters({
                enabled: languageEnabled.checked,
                mode: languageMode.value === 'allow' ? 'allow' : 'block',
                selected: normalizePopupLanguageSelection(popupLanguageSelected)
            });
        }, 180);
    }

    languageEnabled.addEventListener('change', () => { updatePopupLanguageSummary(); schedulePopupLanguageSave(); });
    languageMode.addEventListener('change', () => { updatePopupLanguageSummary(); schedulePopupLanguageSave(); });
    languageSearch.addEventListener('input', renderPopupLanguageList);
    languageClear.addEventListener('click', () => { popupLanguageSelected = []; renderPopupLanguageList(); updatePopupLanguageSummary(); schedulePopupLanguageSave(); });
    languageGroup.querySelector('#popupLanguageFilter_manage')?.addEventListener('click', () => {
        const api = globalThis.FT_EXT ?? globalThis.browser ?? globalThis.chrome;
        const url = api?.runtime?.getURL ? api.runtime.getURL('html/tab-view.html?view=filters&section=languages') : 'html/tab-view.html?view=filters&section=languages';
        if (api?.tabs?.create) Promise.resolve(api.tabs.create({ url })).catch(() => window.open(url, '_blank', 'noopener,noreferrer'));
        else window.open(url, '_blank', 'noopener,noreferrer');
    });

    const videoFiltersRows = feedRowsContainer || (() => {
        const videoFiltersSection = document.createElement('div');
        videoFiltersSection.className = 'content-control-group video-filters-section';
        videoFiltersSection.style.marginTop = '16px';
        videoFiltersSection.style.borderTop = '1px solid var(--ft-color-sem-neutral-border)';
        videoFiltersSection.setAttribute('data-ft-control-group', 'true');
        videoFiltersSection.setAttribute('data-ft-group-title', 'Feeds');

        const videoFiltersHeader = document.createElement('div');
        videoFiltersHeader.className = 'content-control-group__header';

        const videoFiltersTitle = document.createElement('div');
        videoFiltersTitle.className = 'content-control-group__title';
        videoFiltersTitle.textContent = 'Feeds';
        videoFiltersTitle.setAttribute('data-ft-i18n', 'popup.feeds');

        videoFiltersHeader.appendChild(videoFiltersTitle);
        videoFiltersSection.appendChild(videoFiltersHeader);

        const rows = document.createElement('div');
        rows.className = 'content-control-group__rows';
        videoFiltersSection.appendChild(rows);
        contentTab.appendChild(videoFiltersSection);
        return rows;
    })();

    // Duration filter row (compact)
    const durationRow = document.createElement('div');
    durationRow.className = 'toggle-row';
    durationRow.setAttribute('data-ft-control-row', 'true');
    durationRow.setAttribute('data-ft-search', 'duration filter');

    const durationInfo = document.createElement('div');
    durationInfo.className = 'toggle-info';

    const durationTitle = document.createElement('div');
    durationTitle.className = 'toggle-title';
    durationTitle.textContent = 'Duration Filter';
    durationTitle.title = 'Hide long videos (>60m)';
    durationTitle.setAttribute('data-ft-i18n', 'popup.durationFilter');
    durationTitle.setAttribute('data-ft-i18n-title', 'popup.durationHint');

    durationInfo.appendChild(durationTitle);

    const durationToggle = document.createElement('label');
    durationToggle.className = 'switch';

    const durationCheckbox = document.createElement('input');
    durationCheckbox.type = 'checkbox';
    durationCheckbox.id = 'popupVideoFilter_duration_enabled';

    const durationSlider = document.createElement('span');
    durationSlider.className = 'slider round';

    durationToggle.appendChild(durationCheckbox);
    durationToggle.appendChild(durationSlider);

    durationRow.appendChild(durationInfo);
    durationRow.appendChild(durationToggle);
    videoFiltersRows.appendChild(durationRow);

    const kidsDurationRow = document.createElement('div');
    kidsDurationRow.className = 'toggle-row ft-kids-sub-toggle-row';
    kidsDurationRow.setAttribute('data-ft-control-row', 'true');
    kidsDurationRow.setAttribute('data-ft-search', 'duration filter');

    const kidsDurationInfo = document.createElement('div');
    kidsDurationInfo.className = 'toggle-info';

    const kidsDurationTitle = document.createElement('div');
    kidsDurationTitle.className = 'toggle-title';
    kidsDurationTitle.textContent = 'Duration Filter';
    kidsDurationTitle.setAttribute('data-ft-i18n', 'popup.durationFilter');

    kidsDurationInfo.appendChild(kidsDurationTitle);

    const kidsDurationToggle = document.createElement('label');
    kidsDurationToggle.className = 'switch';

    const kidsDurationCheckbox = document.createElement('input');
    kidsDurationCheckbox.type = 'checkbox';
    kidsDurationCheckbox.id = 'popupVideoFilter_duration_enabled_kids';

    const kidsDurationSlider = document.createElement('span');
    kidsDurationSlider.className = 'slider round';

    kidsDurationToggle.appendChild(kidsDurationCheckbox);
    kidsDurationToggle.appendChild(kidsDurationSlider);

    kidsDurationRow.appendChild(kidsDurationInfo);
    kidsDurationRow.appendChild(kidsDurationToggle);

    // Upload date filter row (compact)
    const uploadDateRow = document.createElement('div');
    uploadDateRow.className = 'toggle-row';
    uploadDateRow.setAttribute('data-ft-control-row', 'true');
    uploadDateRow.setAttribute('data-ft-search', 'upload date filter');

    const uploadDateInfo = document.createElement('div');
    uploadDateInfo.className = 'toggle-info';

    const uploadDateTitle = document.createElement('div');
    uploadDateTitle.className = 'toggle-title';
    uploadDateTitle.textContent = 'Upload Date Filter';
    uploadDateTitle.title = 'Shows videos from the past 30 days';
    uploadDateTitle.setAttribute('data-ft-i18n', 'popup.uploadDateFilter');
    uploadDateTitle.setAttribute('data-ft-i18n-title', 'popup.uploadDateHint');

    uploadDateInfo.appendChild(uploadDateTitle);

    const uploadDateToggle = document.createElement('label');
    uploadDateToggle.className = 'switch';

    const uploadDateCheckbox = document.createElement('input');
    uploadDateCheckbox.type = 'checkbox';
    uploadDateCheckbox.id = 'popupVideoFilter_uploadDate_enabled';

    const uploadDateSlider = document.createElement('span');
    uploadDateSlider.className = 'slider round';

    uploadDateToggle.appendChild(uploadDateCheckbox);
    uploadDateToggle.appendChild(uploadDateSlider);

    uploadDateRow.appendChild(uploadDateInfo);
    uploadDateRow.appendChild(uploadDateToggle);
    videoFiltersRows.appendChild(uploadDateRow);

    const kidsUploadDateRow = document.createElement('div');
    kidsUploadDateRow.className = 'toggle-row ft-kids-sub-toggle-row';
    kidsUploadDateRow.setAttribute('data-ft-control-row', 'true');
    kidsUploadDateRow.setAttribute('data-ft-search', 'upload date filter');

    const kidsUploadDateInfo = document.createElement('div');
    kidsUploadDateInfo.className = 'toggle-info';

    const kidsUploadDateTitle = document.createElement('div');
    kidsUploadDateTitle.className = 'toggle-title';
    kidsUploadDateTitle.textContent = 'Upload Date Filter';
    kidsUploadDateTitle.setAttribute('data-ft-i18n', 'popup.uploadDateFilter');

    kidsUploadDateInfo.appendChild(kidsUploadDateTitle);

    const kidsUploadDateToggle = document.createElement('label');
    kidsUploadDateToggle.className = 'switch';

    const kidsUploadDateCheckbox = document.createElement('input');
    kidsUploadDateCheckbox.type = 'checkbox';
    kidsUploadDateCheckbox.id = 'popupVideoFilter_uploadDate_enabled_kids';

    const kidsUploadDateSlider = document.createElement('span');
    kidsUploadDateSlider.className = 'slider round';

    kidsUploadDateToggle.appendChild(kidsUploadDateCheckbox);
    kidsUploadDateToggle.appendChild(kidsUploadDateSlider);

    kidsUploadDateRow.appendChild(kidsUploadDateInfo);
    kidsUploadDateRow.appendChild(kidsUploadDateToggle);

    // Uppercase title filter row (compact)
    const uppercaseRow = document.createElement('div');
    uppercaseRow.className = 'toggle-row';
    uppercaseRow.setAttribute('data-ft-control-row', 'true');
    uppercaseRow.setAttribute('data-ft-search', 'uppercase title filter');

    const uppercaseInfo = document.createElement('div');
    uppercaseInfo.className = 'toggle-info';

    const uppercaseTitle = document.createElement('div');
    uppercaseTitle.className = 'toggle-title';
    uppercaseTitle.textContent = 'Uppercase Title Filter';
    uppercaseTitle.title = 'Block AI slop with ALL CAPS titles';
    uppercaseTitle.setAttribute('data-ft-i18n', 'popup.uppercaseFilter');
    uppercaseTitle.setAttribute('data-ft-i18n-title', 'popup.uppercaseHint');

    uppercaseInfo.appendChild(uppercaseTitle);

    const uppercaseToggle = document.createElement('label');
    uppercaseToggle.className = 'switch';

    const uppercaseCheckbox = document.createElement('input');
    uppercaseCheckbox.type = 'checkbox';
    uppercaseCheckbox.id = 'popupVideoFilter_uppercase_enabled';

    const uppercaseSlider = document.createElement('span');
    uppercaseSlider.className = 'slider round';

    uppercaseToggle.appendChild(uppercaseCheckbox);
    uppercaseToggle.appendChild(uppercaseSlider);

    uppercaseRow.appendChild(uppercaseInfo);
    uppercaseRow.appendChild(uppercaseToggle);
    videoFiltersRows.appendChild(uppercaseRow);

    const kidsUppercaseRow = document.createElement('div');
    kidsUppercaseRow.className = 'toggle-row ft-kids-sub-toggle-row';
    kidsUppercaseRow.setAttribute('data-ft-control-row', 'true');
    kidsUppercaseRow.setAttribute('data-ft-search', 'uppercase title filter');

    const kidsUppercaseInfo = document.createElement('div');
    kidsUppercaseInfo.className = 'toggle-info';

    const kidsUppercaseTitle = document.createElement('div');
    kidsUppercaseTitle.className = 'toggle-title';
    kidsUppercaseTitle.textContent = 'Uppercase Title Filter';
    kidsUppercaseTitle.setAttribute('data-ft-i18n', 'popup.uppercaseFilter');

    kidsUppercaseInfo.appendChild(kidsUppercaseTitle);

    const kidsUppercaseToggle = document.createElement('label');
    kidsUppercaseToggle.className = 'switch';

    const kidsUppercaseCheckbox = document.createElement('input');
    kidsUppercaseCheckbox.type = 'checkbox';
    kidsUppercaseCheckbox.id = 'popupVideoFilter_uppercase_enabled_kids';

    const kidsUppercaseSlider = document.createElement('span');
    kidsUppercaseSlider.className = 'slider round';

    kidsUppercaseToggle.appendChild(kidsUppercaseCheckbox);
    kidsUppercaseToggle.appendChild(kidsUppercaseSlider);

    kidsUppercaseRow.appendChild(kidsUppercaseInfo);
    kidsUppercaseRow.appendChild(kidsUppercaseToggle);

    const manageInTab = document.createElement('button');
    manageInTab.className = 'video-filters-manage';
    manageInTab.type = 'button';
    manageInTab.textContent = 'Manage in Tab View';
    manageInTab.setAttribute('data-ft-i18n', 'popup.manageInTab');

    videoFiltersRows.appendChild(manageInTab);

    // Wire up popup video filter event listeners
    function updatePopupVideoFilterUI() {
        if (!videoFiltersRows) return;
    }

    function applyPopupContentFilters(contentFilters = {}) {
        const durationEnabled = document.getElementById('popupVideoFilter_duration_enabled');
        const uploadEnabled = document.getElementById('popupVideoFilter_uploadDate_enabled');
        const uppercaseEnabled = document.getElementById('popupVideoFilter_uppercase_enabled');

        const kidsDurationEnabled = document.getElementById('popupVideoFilter_duration_enabled_kids');
        const kidsUploadEnabled = document.getElementById('popupVideoFilter_uploadDate_enabled_kids');
        const kidsUppercaseEnabled = document.getElementById('popupVideoFilter_uppercase_enabled_kids');

        if (durationEnabled) durationEnabled.checked = !!contentFilters.duration?.enabled;
        if (uploadEnabled) uploadEnabled.checked = !!contentFilters.uploadDate?.enabled;
        if (uppercaseEnabled) uppercaseEnabled.checked = !!contentFilters.uppercase?.enabled;

    }

    function applyPopupKidsContentFilters(contentFilters = {}) {
        const kidsDurationEnabled = document.getElementById('popupVideoFilter_duration_enabled_kids')
            || document.getElementById('popupVideoFilter_duration_enabled');
        const kidsUploadEnabled = document.getElementById('popupVideoFilter_uploadDate_enabled_kids')
            || document.getElementById('popupVideoFilter_uploadDate_enabled');
        const kidsUppercaseEnabled = document.getElementById('popupVideoFilter_uppercase_enabled_kids')
            || document.getElementById('popupVideoFilter_uppercase_enabled');

        if (kidsDurationEnabled) kidsDurationEnabled.checked = !!contentFilters.duration?.enabled;
        if (kidsUploadEnabled) kidsUploadEnabled.checked = !!contentFilters.uploadDate?.enabled;
        if (kidsUppercaseEnabled) kidsUppercaseEnabled.checked = !!contentFilters.uppercase?.enabled;
    }

    async function resolveProfileTypeFromTabs() {
        try {
            const tabsApi = (globalThis.FT_EXT ?? globalThis.browser ?? globalThis.chrome)?.tabs;
            if (!tabsApi || typeof tabsApi.query !== 'function') return 'main';

            const tabs = (await tabsApi.query({ active: true, currentWindow: true })) || [];

            const url = String(tabs && tabs[0] && tabs[0].url ? tabs[0].url : '');
            if (url && /^(https?:\/\/)?([^\/]+\.)?youtubekids\.com\b/i.test(url)) {
                return 'kids';
            }
        } catch (e) {
        }
        return 'main';
    }

    // Compact "YouTube Kids profiles" entry while the active tab is youtubekids.com.
    // The background reads the roster from that tab; only hashed keys, names and ages reach the popup.
    async function renderPopupKidsYouTubeProfiles() {
        const api = globalThis.FT_EXT ?? globalThis.browser ?? globalThis.chrome;
        const contract = window.FilterTubeKidsYouTubeProfiles;
        if (!api?.tabs?.query || !contract) return;
        const send = async (payload) => {
            try {
                return await api.runtime.sendMessage(payload);
            } catch (e) {
                return null;
            }
        };
        let tabs = [];
        try {
            tabs = (await api.tabs.query({ active: true, currentWindow: true })) || [];
        } catch (e) {
            tabs = [];
        }
        const tab = tabs[0];
        if (!tab || !/^https:\/\/([a-z0-9-]+\.)?youtubekids\.com\//i.test(String(tab.url || ''))) return;
        let section = document.getElementById('ftPopupKidsProfiles');
        if (!section) {
            section = document.createElement('section');
            section.id = 'ftPopupKidsProfiles';
            section.className = 'ft-popup-kids-profiles';
            section.setAttribute('aria-labelledby', 'ftPopupKidsProfilesTitle');
            const title = document.createElement('p');
            title.id = 'ftPopupKidsProfilesTitle'; title.className = 'ft-popup-kids-profiles__title';
            title.textContent = popupUiText('popup.kidsProfiles.title', 'YouTube Kids profiles');
            const chips = document.createElement('div'); chips.className = 'ft-popup-kids-profiles__chips';
            const status = document.createElement('p'); status.className = 'ft-popup-kids-profiles__status'; status.setAttribute('aria-live', 'polite');
            const manage = document.createElement('button');
            manage.type = 'button'; manage.className = 'ft-popup-kids-profiles__manage';
            manage.textContent = popupUiText('popup.kidsProfiles.manage', 'Link profiles in Kids Mode');
            manage.addEventListener('click', () => api.tabs.create({ url: api.runtime.getURL('html/tab-view.html?view=kids') }));
            section.append(title, chips, status, manage);
            const anchorNode = document.querySelector('.ft-popup-apps');
            if (anchorNode?.parentNode) anchorNode.parentNode.insertBefore(section, anchorNode);
            else (document.querySelector('.ft-popup-shell__frame') || document.body).appendChild(section);
        }
        const chips = section.querySelector('.ft-popup-kids-profiles__chips');
        const status = section.querySelector('.ft-popup-kids-profiles__status');
        status.textContent = popupUiText('popup.kidsProfiles.loading', 'Reading profiles…');
        const [result, stored] = await Promise.all([
            send({ action: 'FilterTube_KidsProfilesRoster', tabId: tab.id }),
            new Promise(resolve => api.storage.local.get(['ftProfilesV4'], data => resolve(data?.ftProfilesV4 || null)))
        ]);
        const profiles = Array.isArray(result?.profiles) ? result.profiles : [];
        status.textContent = result?.status === 'signed_out'
            ? popupUiText('popup.kidsProfiles.signedOut', 'Sign in to YouTube Kids to choose a profile.')
            : (!result?.ok || result.status !== 'ok') ? popupUiText('popup.kidsProfiles.failed', 'Profiles could not be read.')
                : profiles.length ? '' : popupUiText('popup.kidsProfiles.none', 'No YouTube Kids profiles yet.');
        const actorId = stored?.activeProfileId || 'default';
        const links = contract.normalizeLinks(stored?.[contract.LINKS_KEY]);
        if (result?.parent && contract.linkedParentDecision(links, actorId, result.parent.parentKey) === 'switch_needed') {
            const link = contract.linkFor(links, actorId);
            status.textContent = popupUiText('popup.kidsProfiles.parentMismatch', "This profile uses {kid} in {parent}'s account. Switch the parent account in Kids Mode.",
                { kid: link.displayName, parent: link.parentName });
        }
        chips.replaceChildren(...profiles.map(kid => {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'ft-popup-kids-profiles__chip' + (kid.selected ? ' is-selected' : '');
            chip.setAttribute('aria-pressed', kid.selected ? 'true' : 'false');
            chip.textContent = kid.ageYears !== null && kid.ageYears !== undefined
                ? popupUiText('popup.kidsProfiles.nameAge', '{name} · {age}', { name: kid.displayName, age: kid.ageYears }) : kid.displayName;
            const decision = contract.switchDecision(stored, links, actorId, kid.personaKey);
            chip.disabled = kid.selected || decision !== 'allowed';
            if (decision !== 'allowed') chip.title = popupUiText('popup.kidsProfiles.locked', 'A parent chooses who watches on this profile.');
            chip.addEventListener('click', async () => {
                const response = await send({ action: 'FilterTube_KidsProfilesSwitch', personaKey: kid.personaKey, tabId: tab.id });
                status.textContent = response?.ok
                    ? popupUiText('popup.kidsProfiles.switching', 'Switching to {name}…', { name: kid.displayName })
                    : popupUiText('popup.kidsProfiles.switchFailed', 'Could not switch profiles.');
            });
            return chip;
        }));
    }

    async function updatePopupVideoFiltersVisibility() {
        const profileType = await resolveProfileTypeFromTabs();
        const showKids = profileType === 'kids';
        document.documentElement.dataset.pageTone = showKids ? 'pink' : 'amber';

        const mainRows = [
            document.getElementById('popupVideoFilter_duration_enabled')?.closest('.toggle-row'),
            document.getElementById('popupVideoFilter_uploadDate_enabled')?.closest('.toggle-row'),
            document.getElementById('popupVideoFilter_uppercase_enabled')?.closest('.toggle-row')
        ].filter(Boolean);

        const kidsRows = [
            document.getElementById('popupVideoFilter_duration_enabled_kids')?.closest('.toggle-row'),
            document.getElementById('popupVideoFilter_uploadDate_enabled_kids')?.closest('.toggle-row'),
            document.getElementById('popupVideoFilter_uppercase_enabled_kids')?.closest('.toggle-row')
        ].filter(Boolean);

        if (kidsRows.length === 0) {
            mainRows.forEach(row => row.style.display = 'flex');
        } else {
            mainRows.forEach(row => row.style.display = showKids ? 'none' : 'flex');
            kidsRows.forEach(row => row.style.display = showKids ? 'flex' : 'none');
        }

        const key = showKids ? 'popup.manageKidsControls' : 'popup.manageCategories';
        manageInTab.setAttribute('data-ft-i18n', key);
        manageInTab.textContent = popupUiText(key,
            showKids ? 'Manage Kids Content Controls in Tab View' : 'Manage Categories in Tab View');
    }

    async function applyPopupVideoFiltersForActiveProfile() {
        try {
            const profileType = await resolveProfileTypeFromTabs();
            const state = StateManager.getState();
            if (profileType === 'kids') {
                applyPopupKidsContentFilters(state?.kids?.contentFilters || {});
                applyPopupCategoryFilters(state?.kids?.categoryFilters || {}, 'kids');
                applyPopupLanguageFilters({}, 'kids');
            } else {
                applyPopupContentFilters(state?.contentFilters || {});
                applyPopupCategoryFilters(state?.categoryFilters || {}, 'main');
                applyPopupLanguageFilters(state?.languageFilters || {}, 'main');
            }
        } catch (e) {
        }
    }

    function savePopupVideoFilters(profileType) {
        const state = StateManager.getState();
        const type = profileType === 'kids' ? 'kids' : 'main';

        if (type === 'kids') {
            const durationEnabled = (document.getElementById('popupVideoFilter_duration_enabled_kids')
                || document.getElementById('popupVideoFilter_duration_enabled'))?.checked || false;
            const uploadEnabled = (document.getElementById('popupVideoFilter_uploadDate_enabled_kids')
                || document.getElementById('popupVideoFilter_uploadDate_enabled'))?.checked || false;
            const uppercaseEnabled = (document.getElementById('popupVideoFilter_uppercase_enabled_kids')
                || document.getElementById('popupVideoFilter_uppercase_enabled'))?.checked || false;
            const prior = state?.kids?.contentFilters || {};
            return StateManager.updateKidsContentFilters({
                duration: { ...(prior.duration || {}), enabled: durationEnabled },
                uploadDate: { ...(prior.uploadDate || {}), enabled: uploadEnabled },
                uppercase: { ...(prior.uppercase || {}), enabled: uppercaseEnabled }
            });
        }

        const durationEnabled = document.getElementById('popupVideoFilter_duration_enabled')?.checked || false;
        const uploadEnabled = document.getElementById('popupVideoFilter_uploadDate_enabled')?.checked || false;
        const uppercaseEnabled = document.getElementById('popupVideoFilter_uppercase_enabled')?.checked || false;
        const prior = state?.contentFilters || {};
        return StateManager.updateContentFilters({
            duration: { ...(prior.duration || {}), enabled: durationEnabled },
            uploadDate: { ...(prior.uploadDate || {}), enabled: uploadEnabled },
            uppercase: { ...(prior.uppercase || {}), enabled: uppercaseEnabled }
        });
    }

    // Attach listeners after delay
    setTimeout(() => {
        const durationEnabled = document.getElementById('popupVideoFilter_duration_enabled');
        const uploadEnabled = document.getElementById('popupVideoFilter_uploadDate_enabled');
        const uppercaseEnabled = document.getElementById('popupVideoFilter_uppercase_enabled');

        const kidsDurationEnabled = document.getElementById('popupVideoFilter_duration_enabled_kids');
        const kidsUploadEnabled = document.getElementById('popupVideoFilter_uploadDate_enabled_kids');
        const kidsUppercaseEnabled = document.getElementById('popupVideoFilter_uppercase_enabled_kids');

        durationEnabled?.addEventListener('change', async () => {
            const profileType = await resolveProfileTypeFromTabs();
            savePopupVideoFilters(profileType);
        });
        uploadEnabled?.addEventListener('change', async () => {
            const profileType = await resolveProfileTypeFromTabs();
            savePopupVideoFilters(profileType);
        });
        uppercaseEnabled?.addEventListener('change', async () => {
            const profileType = await resolveProfileTypeFromTabs();
            savePopupVideoFilters(profileType);
        });
        kidsDurationEnabled?.addEventListener('change', async () => {
            const profileType = await resolveProfileTypeFromTabs();
            if (profileType === 'kids') {
                savePopupVideoFilters('kids');
            }
        });
        kidsUploadEnabled?.addEventListener('change', async () => {
            const profileType = await resolveProfileTypeFromTabs();
            if (profileType === 'kids') {
                savePopupVideoFilters('kids');
            }
        });
        kidsUppercaseEnabled?.addEventListener('change', async () => {
            const profileType = await resolveProfileTypeFromTabs();
            if (profileType === 'kids') {
                savePopupVideoFilters('kids');
            }
        });

        categoryEnabled.addEventListener('change', () => {
            updatePopupCategorySummary();
            schedulePopupCategorySave();
        });
        categoryMode.addEventListener('change', () => {
            updatePopupCategorySummary();
            schedulePopupCategorySave();
        });
        categorySearch.addEventListener('input', renderPopupCategoryList);
        categoryClear.addEventListener('click', () => {
            popupCategorySelected = [];
            renderPopupCategoryList();
            updatePopupCategorySummary();
            schedulePopupCategorySave();
        });

        categoryManage.addEventListener('click', () => {
            const api = globalThis.FT_EXT ?? globalThis.browser ?? globalThis.chrome;
            const relativeUrl = popupCategoryProfileType === 'kids'
                ? 'html/tab-view.html?view=kids&section=content'
                : 'html/tab-view.html?view=filters&section=categories';
            const url = api?.runtime?.getURL ? api.runtime.getURL(relativeUrl) : relativeUrl;
            if (typeof api?.tabs?.create === 'function') {
                Promise.resolve(api.tabs.create({ url })).catch(() => {
                    window.open(url, '_blank', 'noopener,noreferrer');
                });
            } else {
                window.open(url, '_blank', 'noopener,noreferrer');
            }
        });

        manageInTab.addEventListener('click', () => {
            try {
                resolveProfileTypeFromTabs().then((profileType) => {
                    const isKids = profileType === 'kids';
                    const api = globalThis.FT_EXT ?? globalThis.browser ?? globalThis.chrome;
                    const relativeUrl = isKids
                        ? 'html/tab-view.html?view=kids&section=content'
                        : 'html/tab-view.html?view=filters&section=categories';
                    const url = api?.runtime?.getURL ? api.runtime.getURL(relativeUrl) : relativeUrl;
                    if (typeof api?.tabs?.create === 'function') {
                        Promise.resolve(api.tabs.create({ url })).catch(() => {
                            window.open(url, '_blank', 'noopener,noreferrer');
                        });
                    } else {
                        window.open(url, '_blank', 'noopener,noreferrer');
                    }
                });
            } catch (e) {
            }
        });

        applyPopupVideoFiltersForActiveProfile();
        updatePopupVideoFilterUI();
        updatePopupVideoFiltersVisibility();
        renderPopupKidsYouTubeProfiles().catch(() => {});
    }, 100);

    // Undo after a removal, as the app's PaperUndoBar.
    UIComponents.attachRemovalUndo?.(StateManager);

    StateManager.subscribe((eventType, data) => {
        if (eventType === 'contentFiltersUpdated') {
            applyPopupVideoFiltersForActiveProfile();
        }
        if (eventType === 'kidsContentFiltersUpdated') {
            applyPopupVideoFiltersForActiveProfile();
        }
        if (eventType === 'categoryFiltersUpdated' || eventType === 'kidsCategoryFiltersUpdated') {
            applyPopupVideoFiltersForActiveProfile();
        }
        if (eventType === 'languageFiltersUpdated') {
            applyPopupVideoFiltersForActiveProfile();
        }
    });

    // Create tabs using UIComponents
    const tabs = UIComponents.createTabs({
        tabs: [
            { id: 'keywords', label: 'Keywords', content: keywordsContent },
            { id: 'channels', label: 'Channels', content: channelsContent },
            {
                id: 'content',
                label: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><line x1="3" y1="9" x2="21" y2="9"></line><line x1="9" y1="21" x2="9" y2="9"></line></svg>',
                content: contentTab
            }
        ],
        defaultTab: 'keywords'
    });

    container.appendChild(tabs.container);
    window.addEventListener('filtertube-ui-locale-changed', () => {
        window.FilterTubeUiLocalization?.apply?.(container);
        updatePopupCategorySummary();
        updatePopupLanguageSummary();
        updatePopupVideoFiltersVisibility();
    });
}

// Main initialization
document.addEventListener('DOMContentLoaded', async () => {
    try {
        window.FilterTubeIsUiLocked = () => true;
    } catch (e) {
    }

    // Initialize tabs first
    initializePopupFiltersTabs();

    // Get DOM elements
    const newKeywordInput = document.getElementById('newKeywordInput');
    const addKeywordBtn = document.getElementById('addKeywordBtn');
    const keywordList = document.getElementById('keywordList');
    const searchKeywordsPopup = document.getElementById('searchKeywordsPopup');

    const channelInput = document.getElementById('channelInput');
    const addChannelBtn = document.getElementById('addChannelBtn');
    const channelListEl = document.getElementById('channelList');
    const searchChannelsPopup = document.getElementById('searchChannelsPopup');

    const ftTopBarListModeControlsPopup = document.getElementById('ftTopBarListModeControlsPopup');

    const contentControlsContainer = document.getElementById('popupFiltersTabsContainer');
    const contentControlCheckboxes = contentControlsContainer
        ? contentControlsContainer.querySelectorAll('input[type="checkbox"][data-ft-setting]')
        : [];

    function applyPopupContentControlsVisibility(profileType) {
        if (!contentControlsContainer) return;
        const type = profileType === 'kids' ? 'kids' : 'main';
        const groups = contentControlsContainer.querySelectorAll('[data-ft-control-group]');
        const allowedKidsGroups = new Set(['category', 'feed']);
        groups.forEach(groupEl => {
            const id = (groupEl.getAttribute('data-ft-group-id') || '').trim();
            if (type === 'kids') {
                groupEl.hidden = !allowedKidsGroups.has(id);
            } else {
                groupEl.hidden = false;
            }

            if (type === 'kids' && id === 'feed') {
                try {
                    const rows = groupEl.querySelectorAll('.toggle-row');
                    rows.forEach(row => {
                        const hasCatalogToggle = !!row.querySelector('input[type="checkbox"][data-ft-setting]');
                        if (hasCatalogToggle) {
                            row.hidden = true;
                        } else {
                            row.hidden = false;
                        }
                    });
                } catch (e) {
                }
            } else {
                try {
                    const rows = groupEl.querySelectorAll('.toggle-row');
                    rows.forEach(row => row.hidden = false);
                } catch (e) {
                }
            }
        });
        try {
            filterContentControlsPopup();
        } catch (e) {
        }
    }

    // Declared before any listener that reads it: a locale change can fire during start-up.
    let isPopupChannelAddInProgress = false;

    const openInTabBtn = document.getElementById('openInTabBtn');
    const toggleEnabledBrandBtn = document.getElementById('toggleEnabledBrandBtn');

    const ftProfileMenuPopup = document.getElementById('ftProfileMenuPopup');
    const ftProfileBadgeBtnPopup = document.getElementById('ftProfileBadgeBtnPopup');
    const ftProfileDropdownPopup = document.getElementById('ftProfileDropdownPopup');
    const ftManagedTimeStatusPopup = document.getElementById('ftManagedTimeStatusPopup');
    const ftManagedTimeStatusValuePopup = document.getElementById('ftManagedTimeStatusValuePopup');

    let profilesV4Cache = null;
    let isHandlingProfileSwitch = false;
    let popupSelfControlSessionState = null;
    let popupActiveProfileType = 'main';
    const unlockedProfiles = new Set();

    async function sendRuntimeMessage(payload) {
        try {
            const api = globalThis.FT_EXT ?? globalThis.browser ?? globalThis.chrome;
            if (typeof api?.runtime?.sendMessage !== 'function') {
                return null;
            }
            return await api.runtime.sendMessage(payload);
        } catch (e) {
            return null;
        }
    }

    function formatPopupManagedTimeRemaining(seconds, compact = false) {
        const safeSeconds = Math.max(0, Math.floor(Number(seconds) || 0));
        if (safeSeconds <= 0) return popupUiText('popup.limitReached', 'Limit reached');
        const hours = Math.floor(safeSeconds / 3600);
        const minutes = Math.floor((safeSeconds % 3600) / 60);
        const remainder = safeSeconds % 60;
        if (hours > 0) {
            return compact
                ? popupUiText('popup.timeHoursMinutesCompact', '{hours}h {minutes}m', { hours, minutes })
                : popupUiText('popup.timeHoursMinutesLeft', '{hours}h {minutes}m left', { hours, minutes });
        }
        if (minutes > 0) {
            return compact
                ? popupUiText('popup.timeMinutesSecondsCompact', '{minutes}m {seconds}s', { minutes, seconds: remainder })
                : popupUiText('popup.timeMinutesSecondsLeft', '{minutes}m {seconds}s left', { minutes, seconds: remainder });
        }
        return compact
            ? popupUiText('popup.timeSecondsCompact', '{seconds}s', { seconds: remainder })
            : popupUiText('popup.timeSecondsLeft', '{seconds}s left', { seconds: remainder });
    }

    async function refreshPopupManagedTimeStatus() {
        if (!ftManagedTimeStatusPopup || !ftManagedTimeStatusValuePopup) return;
        const selfControlWasActive = popupSelfControlSessionState?.active === true;
        const selfControl = await sendRuntimeMessage({ action: 'FilterTube_GetSelfControlSession' });
        popupSelfControlSessionState = selfControl?.ok && selfControl?.active ? selfControl : null;
        if ((popupSelfControlSessionState?.active === true) !== selfControlWasActive && profilesV4Cache) {
            renderProfileSelector(profilesV4Cache);
        }
        const statusLabel = ftManagedTimeStatusPopup.querySelector('.ft-popup-time-status__label');
        if (popupSelfControlSessionState) {
            const remaining = formatPopupManagedTimeRemaining(popupSelfControlSessionState.remainingSeconds, true);
            const hardWhitelist = popupSelfControlSessionState.sessionKind === 'hard_whitelist';
            const statusKey = hardWhitelist ? 'popup.hardWhitelist' : 'popup.strictSession';
            const statusFallback = hardWhitelist ? 'Hard whitelist' : 'Strict session';
            ftManagedTimeStatusPopup.hidden = false;
            ftManagedTimeStatusPopup.classList.remove('is-exhausted');
            ftManagedTimeStatusPopup.classList.add('is-self-control');
            if (statusLabel) {
                statusLabel.textContent = popupUiText(statusKey, statusFallback);
                statusLabel.setAttribute('data-ft-i18n', statusKey);
            }
            ftManagedTimeStatusValuePopup.textContent = remaining;
            const profileName = popupSelfControlSessionState.profileName || popupUiText('popup.activeProfile', 'Active profile');
            ftManagedTimeStatusPopup.title = hardWhitelist
                ? popupUiText('popup.hardWhitelistTimerTitle', 'Main channels allowed for {profileName}: {channelCount} · until the session ends', {
                    profileName,
                    channelCount: Number(popupSelfControlSessionState.allowedChannelCount) || 0
                })
                : popupUiText('popup.strictSessionTimerTitle', '{profileName} is pinned until the session ends', { profileName });
            updatePopupSelfControlLockGateCopy();
            applyLockGateIfNeeded();
            return;
        }
        if (selfControlWasActive && lockGateEl) {
            try { lockGateEl.remove(); } catch (e) { }
            lockGateEl = null;
            applyLockGateIfNeeded();
        }
        ftManagedTimeStatusPopup.classList.remove('is-self-control');
        if (statusLabel) {
            statusLabel.textContent = popupUiText('popup.youtubeTime', 'Viewing time');
            statusLabel.setAttribute('data-ft-i18n', 'popup.youtubeTime');
        }
        const response = await sendRuntimeMessage({
            action: 'FilterTube_GetManagedTimeLimitState',
            profileType: popupActiveProfileType === 'kids' ? 'kids' : 'main'
        });
        if (!response?.ok || response?.enforced !== true) {
            ftManagedTimeStatusPopup.hidden = true;
            ftManagedTimeStatusPopup.classList.remove('is-exhausted');
            ftManagedTimeStatusValuePopup.textContent = '';
            return;
        }
        const timedOut = response.timedOut === true || Number(response.remainingSeconds) <= 0;
        ftManagedTimeStatusPopup.hidden = false;
        ftManagedTimeStatusPopup.classList.toggle('is-exhausted', timedOut);
        const remaining = formatPopupManagedTimeRemaining(response.remainingSeconds);
        ftManagedTimeStatusValuePopup.textContent = remaining;
        ftManagedTimeStatusPopup.title = popupUiText('popup.managedTimeTimerTitle', '{profileName} · {remaining}', {
            profileName: response.profileName || popupUiText('popup.activeProfile', 'Active profile'),
            remaining
        });
    }

    async function syncSessionUnlockStateFromBackground() {
        return;
    }

    async function notifyBackgroundUnlocked(profileId, pin = '') {
        try {
            const id = normalizeString(profileId);
            const normalizedPin = normalizeString(pin);
            if (!id || !normalizedPin) return;
            await sendRuntimeMessage({
                action: 'FilterTube_SessionPinAuth',
                profileId: id,
                pin: normalizedPin
            });
        } catch (e) {
        }
    }

    // The effective mode (js/shared/effective_mode.js): during study the pill says "Study", not the
    // profile's own Blocklist/Whitelist, and opens the Study page instead of switching the list.
    // var without a value: the page can draw the pill before these lines run (no temporal dead zone),
    // and reaching them later must not reset a load already started.
    var popupStudyState;
    var popupStudyLoad;
    var popupStudyTimer;
    var popupStudyAsked;
    function refreshPopupStudyState() {
        popupStudyAsked = true;
        if (popupStudyLoad) return popupStudyLoad;
        popupStudyLoad = (async () => {
            try {
                const resp = await sendRuntimeMessage({ action: 'FilterTube_StudyGetState' });
                popupStudyState = resp && resp.ok !== false ? resp : null;
            } catch (e) {
                popupStudyState = null;
            }
            popupStudyLoad = null;
            renderListModeControls();
            // The pill changes back on its own when the round, the break or the session ends.
            if (popupStudyTimer) clearTimeout(popupStudyTimer);
            const at = [popupStudyState?.until, popupStudyState?.next?.at].map(Number).filter(value => Number.isFinite(value) && value > Date.now());
            if (at.length) popupStudyTimer = setTimeout(refreshPopupStudyState, Math.min(Math.min(...at) - Date.now() + 500, 10 * 60 * 1000));
        })();
        return popupStudyLoad;
    }
    try {
        const storageApi = (globalThis.FT_EXT ?? globalThis.browser ?? globalThis.chrome)?.storage;
        storageApi?.onChanged?.addListener?.((changes, area) => {
            if (area === 'local' && (changes.ftStudyRuntimeV1 || changes.ftProfilesV4)) refreshPopupStudyState();
        });
    } catch (e) {
    }

    function renderStudyModePill(container, effective) {
        const Effective = window.FilterTubeEffectiveMode;
        const text = Effective?.effectiveModeText?.(effective, (key, fallback, values) => popupUiText(key, fallback, values),
            at => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
        if (!text) return false;
        const pill = document.createElement('div');
        pill.className = 'exact-toggle active ft-list-mode-pill ft-list-mode-pill--study';
        pill.dataset.effectiveMode = 'study';
        const icon = document.createElement('span');
        icon.className = 'ft-list-mode-pill__icon';
        icon.setAttribute('aria-hidden', 'true');
        icon.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2M9 2h6"/></svg>';
        const label = document.createElement('span');
        label.textContent = text.label;
        pill.append(icon, label);
        pill.title = text.title;
        pill.setAttribute('aria-label', text.title);
        pill.setAttribute('role', 'link');
        pill.setAttribute('tabindex', '0');
        const open = () => {
            const api = globalThis.FT_EXT ?? globalThis.browser ?? globalThis.chrome;
            const url = api?.runtime?.getURL ? api.runtime.getURL('html/tab-view.html?view=study') : 'html/tab-view.html?view=study';
            if (typeof api?.tabs?.create === 'function') {
                Promise.resolve(api.tabs.create({ url })).catch(() => window.open(url, '_blank'));
            } else {
                window.open(url, '_blank');
            }
        };
        pill.addEventListener('click', open);
        pill.addEventListener('keydown', event => {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); }
        });
        container.appendChild(pill);
        return true;
    }

    function renderListModeControls() {
        const state = StateManager.getState();
        const locked = isUiLocked();
        const resolveProfileTypeFromTabs = async () => {
            try {
                const tabsApi = (globalThis.FT_EXT ?? globalThis.browser ?? globalThis.chrome)?.tabs;
                if (!tabsApi || typeof tabsApi.query !== 'function') return 'main';

                const tabs = (await tabsApi.query({ active: true, currentWindow: true })) || [];

                const url = String(tabs && tabs[0] && tabs[0].url ? tabs[0].url : '');
                if (url && /^(https?:\/\/)?([^\/]+\.)?youtubekids\.com\b/i.test(url)) {
                    return 'kids';
                }
            } catch (e) {
            }
            return 'main';
        };

        const uiProfileType = popupActiveProfileType === 'kids' ? 'kids' : 'main';
        const effectiveMode = uiProfileType === 'kids'
            ? (state?.kids?.mode === 'whitelist' ? 'whitelist' : 'blocklist')
            : (state?.mode === 'whitelist' ? 'whitelist' : 'blocklist');

        if (!ftTopBarListModeControlsPopup) return;
        ftTopBarListModeControlsPopup.innerHTML = '';
        if (!popupStudyAsked) refreshPopupStudyState();
        const studyEffective = window.FilterTubeEffectiveMode?.effectiveModeFor?.(effectiveMode, popupStudyState, Date.now());
        if (studyEffective?.mode === 'study' && renderStudyModePill(ftTopBarListModeControlsPopup, studyEffective)) return;

        const toggle = document.createElement('div');
        toggle.className = [
            'exact-toggle',
            'active',
            'ft-list-mode-pill',
            effectiveMode === 'blocklist' ? 'toggle-variant-red' : ''
        ].filter(Boolean).join(' ');
        const modeKey = effectiveMode === 'whitelist' ? 'popup.whitelist' : 'popup.blocklist';
        const modeLabel = popupUiText(modeKey, effectiveMode === 'whitelist' ? 'Whitelist' : 'Blocklist');
        const modeTooltipKey = effectiveMode === 'whitelist'
            ? 'popup.listMode.whitelistTooltip'
            : 'popup.listMode.blocklistTooltip';
        const modeTooltip = popupUiText(modeTooltipKey, effectiveMode === 'whitelist'
            ? 'Whitelist mode: show content matching Allowed rules'
            : 'Blocklist mode: hide content matching Blocked rules');
        toggle.textContent = modeLabel;
        toggle.setAttribute('data-ft-i18n', modeKey);
        toggle.title = modeTooltip;
        toggle.setAttribute('data-ft-i18n-title', modeTooltipKey);
        toggle.setAttribute('aria-label', modeLabel);
        toggle.setAttribute('data-ft-i18n-aria-label', modeKey);
        toggle.setAttribute('role', 'button');
        toggle.setAttribute('aria-pressed', 'true');
        toggle.setAttribute('tabindex', isUiLocked() ? '-1' : '0');
        if (isUiLocked()) {
            toggle.classList.add('is-disabled');
            toggle.setAttribute('aria-disabled', 'true');
        } else {
            toggle.classList.remove('is-disabled');
            toggle.setAttribute('aria-disabled', 'false');
        }
        const handleModeToggle = async () => {
                if (isUiLocked()) {
                    renderListModeControls();
                    return;
                }

                const profileType = await resolveProfileTypeFromTabs();
                const currentMode = profileType === 'kids'
                    ? (state?.kids?.mode === 'whitelist' ? 'whitelist' : 'blocklist')
                    : (state?.mode === 'whitelist' ? 'whitelist' : 'blocklist');
                const nextState = currentMode !== 'whitelist';

                const whitelistEmpty = profileType === 'kids'
                    ? ((state?.kids?.whitelistChannels?.length || 0) === 0 && (state?.kids?.whitelistKeywords?.length || 0) === 0)
                    : ((state?.whitelistChannels?.length || 0) === 0 && (state?.whitelistKeywords?.length || 0) === 0);
                const blocklistHasRules = profileType === 'kids'
                    ? ((state?.kids?.blockedChannels?.length || 0) > 0 || (state?.kids?.blockedKeywords?.length || 0) > 0)
                    : ((state?.channels?.length || 0) > 0 || (state?.keywords?.length || 0) > 0);
                let copyBlocklist = false;
                if (nextState && whitelistEmpty && blocklistHasRules) {
                    copyBlocklist = window.confirm(profileType === 'kids'
                        ? popupUiText('popup.listMode.copyKidsRulesConfirm',
                            'Copy your current Kids blocked rules into Allowed rules? Your blocked rules will be kept.')
                        : popupUiText('popup.listMode.copyRulesConfirm',
                            'Copy the current blocked rules into Allowed rules? Your blocked rules will be kept.'));
                    if (!copyBlocklist) {
                        UIComponents.showToast(profileType === 'kids'
                            ? popupUiText('popup.listMode.emptyKidsAllowedRules',
                                'Kids Allowed rules are empty: videos will stay hidden until you add allow rules.')
                            : popupUiText('popup.listMode.emptyAllowedRules',
                                'Allowed rules are empty: videos will stay hidden until you add allow rules.'), 'info');
                    }
                } else if (nextState && whitelistEmpty) {
                    UIComponents.showToast(profileType === 'kids'
                        ? popupUiText('popup.listMode.emptyKidsAllowedRules',
                            'Kids Allowed rules are empty: videos will stay hidden until you add allow rules.')
                        : popupUiText('popup.listMode.emptyAllowedRules',
                            'Allowed rules are empty: videos will stay hidden until you add allow rules.'), 'info');
                }

                const resp = await sendRuntimeMessage({
                    action: 'FilterTube_SetListMode',
                    profileType,
                    mode: nextState ? 'whitelist' : 'blocklist',
                    copyBlocklist
                });

                if (!resp || resp.ok !== true) {
                    // During study the list mode is the plan's: the app's loosening sheet says why.
                    if (resp?.error === 'study_loosening' && window.FilterTubeStudyUi?.showLooseningNotice?.(resp.notice)) {
                        renderListModeControls();
                        return;
                    }
                    UIComponents.showToast(popupUiText('popup.listMode.updateFailed', 'Failed to update list mode'), 'error');
                    renderListModeControls();
                    return;
                }

                if (resp.copiedBlocklist) {
                    const copiedCount = (Number(resp.copiedChannels) || 0) + (Number(resp.copiedKeywords) || 0);
                    const copiedKey = copiedCount === 1 ? 'popup.listMode.copiedRule' : 'popup.listMode.copiedRules';
                    const copiedFallback = copiedCount === 1
                        ? 'Copied {count} blocked rule into Allowed rules. Blocked rules were kept.'
                        : 'Copied {count} blocked rules into Allowed rules. Blocked rules were kept.';
                    UIComponents.showToast(popupUiText(copiedKey, copiedFallback, { count: copiedCount }), 'success');
                }

                await StateManager.loadSettings();
                renderKeywords();
                renderChannels();
                updateCheckboxes();
                renderListModeControls();
        };
        toggle.addEventListener('click', handleModeToggle);
        toggle.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                handleModeToggle();
            }
        });

        ftTopBarListModeControlsPopup.appendChild(toggle);

        resolveProfileTypeFromTabs().then(profileType => {
            try {
                const resolved = profileType === 'kids' ? 'kids' : 'main';
                if (popupActiveProfileType !== resolved) {
                    popupActiveProfileType = resolved;
                    try {
                        renderKeywords();
                        renderChannels();
                    } catch (e) {
                    }
                    try {
                        applyPopupContentControlsVisibility(resolved);
                    } catch (e) {
                    }
                    renderListModeControls();
                }
                updateSubscriptionsShortcut();
            } catch (e) {
            }
        });
    }

    let lockGateEl = null;

    function updatePopupSelfControlLockGateCopy() {
        if (!lockGateEl || !popupSelfControlSessionState?.active) return;
        const title = lockGateEl.querySelector('[data-ft-popup-self-control-title]');
        if (title) {
            title.textContent = popupUiText('popup.selfControlSessionActive', 'Self-Control Session Active');
        }
        const hint = lockGateEl.querySelector('[data-ft-popup-self-control-hint]');
        if (hint) {
            hint.textContent = popupUiText(
                'popup.selfControlPinnedHint',
                'This profile and its filters are pinned. {remaining}.',
                { remaining: formatPopupManagedTimeRemaining(popupSelfControlSessionState.remainingSeconds, true) }
            );
        }
    }

    function safeObject(value) {
        return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    }

    function normalizeString(value) {
        return typeof value === 'string' ? value.trim() : '';
    }

    function updateSubscriptionsShortcut() {
        return;
    }

    function extractMasterPinVerifier(profilesV4) {
        const root = safeObject(profilesV4);
        const profiles = safeObject(root.profiles);
        const master = safeObject(profiles.default);
        const security = safeObject(master.security);
        const verifier = security.masterPinVerifier || security.masterPin || null;
        return verifier && typeof verifier === 'object' ? verifier : null;
    }

    function extractProfilePinVerifier(profilesV4, profileId) {
        const root = safeObject(profilesV4);
        const profiles = safeObject(root.profiles);
        const profile = safeObject(profiles[profileId]);
        const security = safeObject(profile.security);
        const verifier = security.profilePinVerifier || security.pinVerifier || null;
        return verifier && typeof verifier === 'object' ? verifier : null;
    }

    function isProfileLocked(profilesV4, profileId) {
        if (profileId === 'default') {
            return !!extractMasterPinVerifier(profilesV4);
        }
        return !!extractProfilePinVerifier(profilesV4, profileId);
    }

    function getProfileLockScope(profilesV4, profileId) {
        if (!isProfileLocked(profilesV4, profileId)) return 'everything';
        const root = safeObject(profilesV4);
        const profiles = safeObject(root.profiles);
        const profile = safeObject(profiles[profileId]);
        const security = safeObject(profile.security);
        if (security.lockScope === 'settings_only' || security.lockSettingsOnly === true) {
            return 'settings_only';
        }
        return 'everything';
    }

    function requiresPinToSwitch(profilesV4, profileId) {
        return isProfileLocked(profilesV4, profileId) && getProfileLockScope(profilesV4, profileId) !== 'settings_only';
    }

    function getProfileName(profilesV4, profileId) {
        const root = safeObject(profilesV4);
        const profiles = safeObject(root.profiles);
        const profile = safeObject(profiles[profileId]);
        const raw = normalizeString(profile.name);
        if (raw) return raw;
        return profileId === 'default'
            ? popupUiText('popup.profile.defaultName', 'Default')
            : popupUiText('popup.profile.genericName', 'Profile');
    }

    function buildProfileLabel(profilesV4, profileId) {
        const name = getProfileName(profilesV4, profileId);
        const locked = isProfileLocked(profilesV4, profileId);
        const type = profileId === 'default' ? 'Master' : getProfileType(profilesV4, profileId) === 'account' ? 'Account' : 'Child';
        const key = `popup.profile.label${type}${locked ? 'Locked' : ''}`;
        // Role words (docs/app/profiles/PROFILES_REDESIGN.md): Parent, Adult, Kids.
        const fallback = `${name} (${PROFILE_ROLE_CHIP[type]}${locked ? ', PIN protected' : ''})`;
        return popupUiText(key, fallback, { name });
    }

    function buildProfileSubtitle(profilesV4, profileId) {
        const locked = isProfileLocked(profilesV4, profileId);
        const type = profileId === 'default' ? 'Master' : getProfileType(profilesV4, profileId) === 'account' ? 'Account' : 'Child';
        const key = `popup.profile.subtitle${type}${locked ? 'Locked' : ''}`;
        const fallback = `${PROFILE_ROLE_LINE[type]}${locked ? ', PIN protected' : ''}`;
        return popupUiText(key, fallback);
    }

    const PROFILE_ROLE_CHIP = Object.freeze({ Master: 'Parent', Account: 'Adult', Child: 'Kids' });
    const PROFILE_ROLE_LINE = Object.freeze({ Master: 'Parent profile', Account: 'Adult profile', Child: 'Kids profile' });

    /** Draws the profile's crayon avatar (initials or its doodle) into `host`. */
    function renderPopupProfileAvatar(host, profilesV4, profileId, size) {
        const render = window.UIComponents?.renderProfileAvatar;
        const profile = safeObject(safeObject(safeObject(profilesV4).profiles)[profileId]);
        if (typeof render !== 'function') {
            host.textContent = getProfileInitial(profilesV4, profileId);
            return host;
        }
        return render(host, {
            id: profileId,
            name: getProfileName(profilesV4, profileId),
            type: getProfileType(profilesV4, profileId),
            avatar: profile.avatar,
            size
        });
    }

    function getProfileType(profilesV4, profileId) {
        const root = safeObject(profilesV4);
        const profiles = safeObject(root.profiles);
        const profile = safeObject(profiles[profileId]);
        if (profileId === 'default') return 'account';
        const rawType = normalizeString(profile.type).toLowerCase();
        return rawType === 'account' ? 'account' : 'child';
    }

    function getProfileAccessCopy(profilesV4, profileId) {
        const name = getProfileName(profilesV4, profileId);
        if (profileId === 'default') {
            return {
                eyebrow: popupUiText('profileAccess.masterEyebrow', 'Master access'),
                title: popupUiText('profileAccess.enterMasterPinTitle', 'Enter Master PIN'),
                message: popupUiText('profileAccess.masterPinMessage', 'Default is protected. Enter the Master PIN to continue.'),
                placeholder: popupUiText('profileAccess.masterPinPlaceholder', 'Master PIN'),
                gateTitle: popupUiText('profileAccess.masterGateTitle', 'Master Profile Locked'),
                gateMessage: popupUiText('profileAccess.masterGateMessage',
                    'Unlock {name} with the Master PIN to view management controls.', { name })
            };
        }
        const type = getProfileType(profilesV4, profileId);
        if (type === 'account') {
            return {
                eyebrow: popupUiText('profileAccess.protectedAccountEyebrow', 'Protected account'),
                title: popupUiText('profileAccess.unlockProfileTitle', 'Unlock {name}', { name }),
                message: popupUiText('profileAccess.lockedAccountMessage',
                    '{name} is a locked independent account. Enter its profile PIN to continue.', { name }),
                placeholder: popupUiText('profileAccess.profilePinPlaceholder', 'Profile PIN'),
                gateTitle: popupUiText('profileAccess.protectedAccountGateTitle', 'Protected Account'),
                gateMessage: popupUiText('profileAccess.unlockProfileGateMessage',
                    'Unlock {name} to view management controls.', { name })
            };
        }
        return {
            eyebrow: popupUiText('profileAccess.protectedProfileEyebrow', 'Protected profile'),
            title: popupUiText('profileAccess.unlockProfileTitle', 'Unlock {name}', { name }),
            message: popupUiText('profileAccess.lockedProfileMessage',
                '{name} is a locked protected profile. Enter its profile PIN to continue.', { name }),
            placeholder: popupUiText('profileAccess.profilePinPlaceholder', 'Profile PIN'),
            gateTitle: popupUiText('profileAccess.protectedProfileGateTitle', 'Protected Profile'),
            gateMessage: popupUiText('profileAccess.unlockProfileGateMessage',
                'Unlock {name} to view management controls.', { name })
        };
    }

    function getParentAccountId(profilesV4, profileId) {
        const root = safeObject(profilesV4);
        const profiles = safeObject(root.profiles);
        if (profileId === 'default') return 'default';
        const type = getProfileType(profilesV4, profileId);
        if (type === 'account') return profileId;
        const profile = safeObject(profiles[profileId]);
        const parent = normalizeString(profile.parentProfileId);
        if (parent && profiles[parent] && getProfileType(profilesV4, parent) === 'account') {
            return parent;
        }
        return 'default';
    }

    function getSortedIdsByName(profilesV4, ids) {
        const out = Array.isArray(ids) ? [...ids] : [];
        out.sort((a, b) => {
            if (a === 'default') return -1;
            if (b === 'default') return 1;
            const an = getProfileName(profilesV4, a).toLowerCase();
            const bn = getProfileName(profilesV4, b).toLowerCase();
            if (an < bn) return -1;
            if (an > bn) return 1;
            return a.localeCompare(b);
        });
        return out;
    }

    function getAccountIds(profilesV4) {
        const root = safeObject(profilesV4);
        const profiles = safeObject(root.profiles);
        const ids = Object.keys(profiles).filter(id => getProfileType(profilesV4, id) === 'account');
        return getSortedIdsByName(profilesV4, ids);
    }

    function getChildrenForAccount(profilesV4, accountId) {
        const root = safeObject(profilesV4);
        const profiles = safeObject(root.profiles);
        const ids = Object.keys(profiles).filter((id) => {
            if (id === 'default') return false;
            if (getProfileType(profilesV4, id) !== 'child') return false;
            return getParentAccountId(profilesV4, id) === accountId;
        });
        return getSortedIdsByName(profilesV4, ids);
    }

    function getProfileColors(seed) {
        try {
            const colorsApi = window.UIComponents?.getProfileColors;
            if (typeof colorsApi === 'function') {
                return colorsApi(seed);
            }
        } catch (e) {
        }
        return {
            bg: 'hsl(0 0% 90%)',
            fg: 'hsl(0 0% 18%)',
            accent: 'hsl(160 40% 40%)',
            accentBg: 'hsla(160, 40%, 40%, 0.14)',
            accentBorder: 'hsla(160, 40%, 40%, 0.55)'
        };
    }

    function getProfileInitial(profilesV4, profileId) {
        const name = normalizeString(getProfileName(profilesV4, profileId)) || normalizeString(profileId);
        const char = name ? name.slice(0, 1).toUpperCase() : '?';
        return char;
    }

    function closeProfileDropdown() {
        if (!ftProfileDropdownPopup || !ftProfileBadgeBtnPopup) return;
        ftProfileDropdownPopup.hidden = true;
        ftProfileDropdownPopup.style.transform = '';
        ftProfileBadgeBtnPopup.setAttribute('aria-expanded', 'false');
    }

    function positionProfileDropdown() {
        if (!ftProfileDropdownPopup || ftProfileDropdownPopup.hidden) return;
        try {
            const rect = ftProfileDropdownPopup.getBoundingClientRect();
            const pad = 8;
            const maxRight = window.innerWidth - pad;
            let shift = 0;
            if (rect.left < pad) {
                shift = pad - rect.left;
            } else if (rect.right > maxRight) {
                shift = maxRight - rect.right;
            }
            ftProfileDropdownPopup.style.transform = shift ? `translateX(${shift}px)` : '';
        } catch (e) {
        }
    }

    function toggleProfileDropdown() {
        if (!ftProfileDropdownPopup || !ftProfileBadgeBtnPopup) return;
        const next = !ftProfileDropdownPopup.hidden;
        ftProfileDropdownPopup.hidden = next;
        ftProfileBadgeBtnPopup.setAttribute('aria-expanded', next ? 'false' : 'true');
        if (!next) {
            requestAnimationFrame(() => positionProfileDropdown());
        }
    }

    /**
     * A wrong PIN (Android 4ff67ce1b PinGateMotion): the field shakes 0, -10, 10, -7, 7, -3, 0 px over
     * 320 ms (still with reduced motion), the polite line says "That PIN didn't work. Try again.", and
     * the field clears for the next try. No sound and no mascot on a PIN gate.
     */
    function rejectPinInput(input, line, text) {
        line.textContent = text;
        line.hidden = false;
        input.value = '';
        input.setAttribute('aria-invalid', 'true');
        input.addEventListener('input', () => input.removeAttribute('aria-invalid'), { once: true });
        try {
            const still = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
            if (!still && typeof input.animate === 'function') {
                input.animate([0, -10, 10, -7, 7, -3, 0].map(x => ({ transform: `translateX(${x}px)` })), { duration: 320, easing: 'ease-out' });
            }
        } catch (e) {
        }
        try { input.focus(); } catch (e) { }
    }

    async function showPromptModal({ eyebrow = '', title, message, placeholder = '', inputType = 'text', confirmText = 'Confirm', cancelText = popupUiText('popup.modal.cancel', 'Cancel'), initialValue = '', check = null }) {
        return new Promise((resolve) => {
            const overlay = document.createElement('div');
            overlay.className = 'ft-modal-overlay';

            const card = document.createElement('div');
            card.className = 'card ft-modal';

            const header = document.createElement('div');
            header.className = 'card-header';
            if (eyebrow) {
                const eyebrowEl = document.createElement('div');
                eyebrowEl.className = 'ft-modal-eyebrow';
                eyebrowEl.textContent = eyebrow;
                header.appendChild(eyebrowEl);
            }
            const titleEl = document.createElement('h3');
            titleEl.className = 'ft-modal-title';
            titleEl.textContent = title;
            header.appendChild(titleEl);

            const body = document.createElement('div');
            body.className = 'card-body ft-modal-body';

            if (message) {
                const msg = document.createElement('div');
                msg.className = 'import-export-hint';
                msg.textContent = message;
                body.appendChild(msg);
            }

            // inputType 'none': a question with two answers; resolves true or null.
            const input = document.createElement('input');
            input.className = 'text-input';
            input.type = inputType === 'none' ? 'hidden' : inputType;
            // A PIN (Android PinGateActivity): eyebrow over the title, the digits centred, Unlock across
            // the card with Cancel under it, the "Try again" line in the danger ink.
            if (inputType === 'none') card.classList.add('is-message');
            if (inputType === 'password') {
                card.classList.add('is-pin');
                card.setAttribute('role', 'dialog');
                card.setAttribute('aria-modal', 'true');
                input.inputMode = 'numeric';
                input.autocomplete = 'off';
                input.setAttribute('aria-label', placeholder || title);
            }
            input.placeholder = placeholder;
            input.value = initialValue;
            if (inputType !== 'none') body.appendChild(input);
            // A wrong answer's line, read politely (the PIN gate's "Try again").
            const errorLine = document.createElement('p');
            errorLine.className = 'ft-modal-error';
            errorLine.setAttribute('role', 'status');
            errorLine.setAttribute('aria-live', 'polite');
            errorLine.hidden = true;
            body.appendChild(errorLine);

            const actions = document.createElement('div');
            actions.className = 'ft-modal-actions';

            const cancelBtn = document.createElement('button');
            cancelBtn.className = 'btn-secondary';
            cancelBtn.type = 'button';
            cancelBtn.textContent = cancelText;

            const okBtn = document.createElement('button');
            okBtn.className = 'btn-primary';
            okBtn.type = 'button';
            okBtn.textContent = confirmText;

            const cleanup = () => {
                try {
                    overlay.remove();
                } catch (e) {
                }
            };

            const closeWith = (value) => {
                cleanup();
                resolve(value);
            };

            cancelBtn.addEventListener('click', () => closeWith(null));
            okBtn.addEventListener('click', async () => {
                const value = inputType === 'none' ? true : input.value;
                if (typeof check !== 'function' || inputType === 'none') { closeWith(value); return; }
                okBtn.disabled = true;
                const result = await Promise.resolve(check(value)).catch(() => ({ ok: false, close: true }));
                okBtn.disabled = false;
                if (result?.ok) closeWith(value);
                else if (result?.close) closeWith(null);
                else rejectPinInput(input, errorLine, result?.message || popupUiText('people.pinTryAgain', "That PIN didn't work. Try again."));
            });

            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    okBtn.click();
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    cancelBtn.click();
                }
            });

            overlay.addEventListener('click', (e) => {
                if (e.target === overlay) {
                    cancelBtn.click();
                }
            });

            actions.appendChild(cancelBtn);
            actions.appendChild(okBtn);
            body.appendChild(actions);

            card.appendChild(header);
            card.appendChild(body);
            overlay.appendChild(card);
            document.body.appendChild(overlay);

            setTimeout(() => {
                try {
                    input.focus();
                    input.select();
                } catch (e) {
                }
            }, 0);
        });
    }

    async function verifyPin(pin, verifier) {
        const Security = window.FilterTubeSecurity || {};
        if (typeof Security.verifyPin !== 'function') {
            throw new Error('Security manager unavailable');
        }
        return Security.verifyPin(pin, verifier);
    }

    async function ensureProfileUnlocked(profilesV4, profileId, options = {}) {
        if (!isProfileLocked(profilesV4, profileId)) return true;
        if (options.everyTime !== true && unlockedProfiles.has(profileId)) return true;

        const verifier = profileId === 'default'
            ? extractMasterPinVerifier(profilesV4)
            : extractProfilePinVerifier(profilesV4, profileId);
        if (!verifier) return true;

        const copy = getProfileAccessCopy(profilesV4, profileId);
        // The background checks the PIN and counts wrong attempts (the same limit as the options page and
        // the app's PIN lockout); a local check stays only for when the background can't answer. A wrong
        // PIN shakes the field and asks again in place (Android PinGateActivity); the limit closes it.
        let auth = null;
        const pin = await showPromptModal({
            eyebrow: copy.eyebrow,
            title: copy.title,
            message: copy.message,
            placeholder: copy.placeholder,
            inputType: 'password',
            confirmText: popupUiText('profileAccess.unlockButton', 'Unlock'),
            check: async value => {
                const entered = normalizeString(value);
                if (!entered) return { ok: false };
                try {
                    auth = await sendRuntimeMessage({ action: 'FilterTube_SessionPinAuth', profileId, pin: entered });
                } catch (e) {
                    auth = null;
                }
                const ok = auth && typeof auth.ok === 'boolean' ? auth.ok : await verifyPin(entered, verifier);
                if (ok) return { ok: true };
                if (auth?.reason === 'rate_limited') {
                    UIComponents.showToast(popupUiText('dashboard.toast.pinRateLimited', 'Too many incorrect PIN attempts. Try again later.'), 'error');
                    return { ok: false, close: true };
                }
                return { ok: false };
            }
        });

        const normalized = normalizeString(pin);
        if (!normalized) return false;
        unlockedProfiles.add(profileId);
        if (!auth) await notifyBackgroundUnlocked(profileId, normalized);
        return true;
    }

    let popupLockScopeBarEl = null;
    function renderPopupLockScopeBar(profilesV4, activeProfileId, hidden) {
        const shouldShow = !hidden
            && !!profilesV4
            && getProfileType(profilesV4, activeProfileId) !== 'child'
            && isProfileLocked(profilesV4, activeProfileId);
        if (!shouldShow) {
            if (popupLockScopeBarEl) {
                try { popupLockScopeBarEl.remove(); } catch (e) {}
                popupLockScopeBarEl = null;
            }
            return;
        }
        const appContent = document.querySelector('.app-content');
        if (!appContent) return;
        let bar = popupLockScopeBarEl;
        if (!bar || !bar.isConnected) {
            bar = document.createElement('div');
            bar.className = 'ft-popup-lock-scope-bar';
            bar.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;margin:0 0 8px;border-radius:10px;border:1px solid var(--border-color,rgba(128,128,128,0.25));font-size:12px;';
            const label = document.createElement('span');
            label.className = 'ft-popup-lock-scope-label';
            label.style.fontWeight = '600';
            const select = document.createElement('select');
            select.className = 'ft-popup-lock-scope-select';
            select.style.cssText = 'font-size:12px;padding:3px 8px;border-radius:8px;border:1px solid var(--border-color,rgba(128,128,128,0.35));background:transparent;color:inherit;';
            const optAll = document.createElement('option');
            optAll.value = 'everything';
            const optSettings = document.createElement('option');
            optSettings.value = 'settings_only';
            select.append(optAll, optSettings);
            select.addEventListener('change', async () => {
                const desiredScope = select.value === 'settings_only' ? 'settings_only' : 'everything';
                const io = window.FilterTubeIO || {};
                const prevScope = getProfileLockScope(profilesV4Cache, activeProfileId);
                if (typeof io.loadProfilesV4 !== 'function' || typeof io.saveProfilesV4 !== 'function') {
                    select.value = prevScope;
                    return;
                }
                const fresh = await io.loadProfilesV4();
                const currentId = normalizeString(fresh?.activeProfileId) || 'default';
                if (!isProfileLocked(fresh, currentId)) {
                    select.value = prevScope;
                    return;
                }
                const ok = await ensureProfileUnlocked(fresh, currentId, { everyTime: true });
                if (!ok) {
                    select.value = prevScope;
                    return;
                }
                const latest = await io.loadProfilesV4();
                const profiles = { ...safeObject(latest?.profiles) };
                const profile = safeObject(profiles[currentId]);
                const security = safeObject(profile.security);
                profiles[currentId] = {
                    ...profile,
                    security: {
                        ...security,
                        lockScope: desiredScope
                    }
                };
                await io.saveProfilesV4({
                    ...latest,
                    schemaVersion: 4,
                    profiles
                });
                await refreshProfilesUI();
                UIComponents.showToast(popupUiText('profileLock.scopeUpdated', 'Lock mode updated'), 'success');
            });
            bar.append(label, select);
            appContent.insertBefore(bar, appContent.firstChild);
            popupLockScopeBarEl = bar;
        }
        const labelEl = bar.querySelector('.ft-popup-lock-scope-label');
        const selectEl = bar.querySelector('.ft-popup-lock-scope-select');
        if (labelEl) labelEl.textContent = popupUiText('profileLock.scopeLabel', 'What the PIN locks');
        if (selectEl) {
            selectEl.setAttribute('aria-label', popupUiText('profileLock.scopeLabel', 'What the PIN locks'));
            if (selectEl.options[0]) selectEl.options[0].textContent = popupUiText('profileLock.scopeEverything', 'Lock everything');
            if (selectEl.options[1]) selectEl.options[1].textContent = popupUiText('profileLock.scopeSettingsOnly', 'Lock settings only');
            selectEl.value = getProfileLockScope(profilesV4, activeProfileId);
        }
    }

    function isUiLocked() {
        try {
            const profilesV4 = profilesV4Cache;
            const activeProfileId = normalizeString(profilesV4?.activeProfileId) || 'default';
            return popupSelfControlSessionState?.active === true || getProfileType(profilesV4, activeProfileId) === 'child' ||
                !!(profilesV4 && isProfileLocked(profilesV4, activeProfileId) && !unlockedProfiles.has(activeProfileId));
        } catch (e) {
        }
        return false;
    }

    function applyLockGateIfNeeded() {
        const profilesV4 = profilesV4Cache;
        const activeProfileId = normalizeString(profilesV4?.activeProfileId) || 'default';
        const selfControlLocked = popupSelfControlSessionState?.active === true;
        const isLocked = selfControlLocked || (profilesV4 && (
            getProfileType(profilesV4, activeProfileId) === 'child' ||
            (isProfileLocked(profilesV4, activeProfileId) && !unlockedProfiles.has(activeProfileId))
        ));

        document.body.classList.toggle('ft-popup-locked', !!isLocked);
        try {
            window.FilterTubeIsUiLocked = () => isUiLocked();
        } catch (e) {
        }

        try {
            updateCheckboxes();
        } catch (e) {
        }

        const appContainer = document.querySelector('.app-container');
        const headerEl = document.querySelector('.app-header');
        const appContent = document.querySelector('.app-content');
        if (!appContainer || !headerEl || !appContent) return;

        if (!isLocked) {
            appContent.hidden = false;
            if (lockGateEl) {
                try {
                    lockGateEl.remove();
                } catch (e) {
                }
                lockGateEl = null;
            }
            renderPopupLockScopeBar(profilesV4, activeProfileId, selfControlLocked);
            return;
        }

        renderPopupLockScopeBar(null, activeProfileId, true);
        appContent.hidden = true;
        if (lockGateEl && lockGateEl.isConnected) return;

        const gate = document.createElement('div');
        gate.className = 'ft-popup-lock-gate';

        const card = document.createElement('div');
        card.className = 'card';

        const cardHeader = document.createElement('div');
        cardHeader.className = 'card-header';
        const copy = getProfileAccessCopy(profilesV4, activeProfileId);
        const activeIsChild = getProfileType(profilesV4, activeProfileId) === 'child';
        const settingsOnlyMode = !activeIsChild && getProfileLockScope(profilesV4, activeProfileId) === 'settings_only';
        const h3 = document.createElement('h3');
        if (selfControlLocked) {
            h3.setAttribute('data-ft-popup-self-control-title', 'true');
            h3.textContent = popupUiText('popup.selfControlSessionActive', 'Self-Control Session Active');
        } else if (settingsOnlyMode) {
            h3.textContent = popupUiText('profileLock.settingsLockedTitle', 'Settings locked');
        } else {
            h3.textContent = activeIsChild
                ? popupUiText('popup.profile.managedChildTitle', 'Managed Protected Profile')
                : copy.gateTitle;
        }
        cardHeader.appendChild(h3);

        const body = document.createElement('div');
        body.className = 'card-body';
        const hint = document.createElement('div');
        hint.className = 'import-export-hint';
        if (selfControlLocked) {
            hint.setAttribute('data-ft-popup-self-control-hint', 'true');
            hint.textContent = popupUiText(
                'popup.selfControlPinnedHint',
                'This profile and its filters are pinned. {remaining}.',
                { remaining: formatPopupManagedTimeRemaining(popupSelfControlSessionState.remainingSeconds, true) }
            );
        } else if (activeIsChild) {
            hint.textContent = popupUiText('popup.profile.managedChildHint',
                'This protected profile can use its own viewing rules, but FilterTube settings and rule editing stay parent-managed. Switch to the parent profile to make changes.');
        } else if (settingsOnlyMode) {
            hint.textContent = popupUiText('profileLock.settingsLockedHint',
                'Watching and switching profiles need no PIN. Enter your PIN to open Controls or change settings.');
        } else {
            hint.textContent = copy.gateMessage;
        }

        const actions = document.createElement('div');
        actions.style.display = 'flex';
        actions.style.gap = '8px';
        actions.style.flexWrap = 'wrap';
        actions.style.marginTop = '12px';

        body.appendChild(hint);
        if (!selfControlLocked) {
            const unlockBtn = document.createElement('button');
            unlockBtn.className = 'btn-primary';
            unlockBtn.type = 'button';
            unlockBtn.textContent = activeIsChild
                ? popupUiText('popup.profile.switchAction', 'Switch Profile')
                : popupUiText('profileAccess.unlockButton', 'Unlock');
            unlockBtn.addEventListener('click', async () => {
                if (activeIsChild) {
                    toggleProfileDropdown();
                    return;
                }
                try {
                    const ok = await ensureProfileUnlocked(profilesV4Cache, activeProfileId);
                    if (!ok) return;
                    await refreshProfilesUI();
                    UIComponents.showToast(popupUiText('popup.pin.unlocked', 'Unlocked'), 'success');
                } catch (e) {
                    UIComponents.showToast(popupUiText('popup.pin.unlockFailed', 'Failed to unlock'), 'error');
                }
            });
            actions.appendChild(unlockBtn);
            if (settingsOnlyMode) {
                const switchBtn = document.createElement('button');
                switchBtn.className = 'btn-secondary';
                switchBtn.type = 'button';
                switchBtn.textContent = popupUiText('popup.profile.switchAction', 'Switch Profile');
                switchBtn.addEventListener('click', () => toggleProfileDropdown());
                actions.appendChild(switchBtn);
            }
        }
        body.appendChild(actions);
        card.appendChild(cardHeader);
        card.appendChild(body);
        gate.appendChild(card);

        appContainer.insertBefore(gate, appContent);
        lockGateEl = gate;
        updatePopupSelfControlLockGateCopy();
    }

    function renderProfileSelector(profilesV4) {
        if (!ftProfileDropdownPopup || !ftProfileBadgeBtnPopup) return;

        const root = safeObject(profilesV4);
        const profiles = safeObject(root.profiles);
        const current = normalizeString(root.activeProfileId) || 'default';

        ftProfileBadgeBtnPopup.textContent = '';
        ftProfileBadgeBtnPopup.classList.add('ft-profile-badge--avatar');
        const badgeAvatar = document.createElement('span');
        ftProfileBadgeBtnPopup.appendChild(renderPopupProfileAvatar(badgeAvatar, profilesV4, current, 40));
        ftProfileBadgeBtnPopup.title = buildProfileLabel(profilesV4, current);
        ftProfileBadgeBtnPopup.setAttribute('aria-label', buildProfileLabel(profilesV4, current));

        ftProfileDropdownPopup.innerHTML = '';

        const appendProfileBtn = (id) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            const locked = isProfileLocked(profilesV4, id);
            const type = getProfileType(profilesV4, id);
            const isChild = type === 'child';
            btn.disabled = popupSelfControlSessionState?.active === true;
            btn.title = btn.disabled
                ? popupUiText('popup.profile.switchLocked', 'Profile switching is locked until the Self-Control Session ends')
                : '';
            btn.className = `ft-profile-dropdown-item${id === current ? ' is-active' : ''}${locked ? ' is-locked' : ''}${isChild ? ' is-child' : ''}`;
            btn.setAttribute('role', 'option');
            btn.setAttribute('aria-selected', id === current ? 'true' : 'false');

            const colors = getProfileColors(id);
            btn.style.setProperty('--ft-profile-accent', colors.accent || '');
            btn.style.setProperty('--ft-profile-accent-bg', colors.accentBg || '');
            btn.style.setProperty('--ft-profile-accent-border', colors.accentBorder || '');

            const avatar = document.createElement('div');
            avatar.className = 'ft-profile-dropdown-avatar';
            renderPopupProfileAvatar(avatar, profilesV4, id, 36);
            btn.className += ` ft-profile-role--${id === 'default' ? 'parent' : (isChild ? 'kids' : 'adult')}`;

            const meta = document.createElement('div');
            meta.className = 'ft-profile-dropdown-meta';

            const nameEl = document.createElement('div');
            nameEl.className = 'ft-profile-dropdown-name';
            nameEl.textContent = getProfileName(profilesV4, id);

            // Android ProfilePickerRow: the name with a quiet role chip, then what the profile is for.
            const role = id === 'default' ? 'parent' : (isChild ? 'kids' : 'adult');
            const kit = window.UIComponents;
            if (kit?.profileRoleChip) nameEl.appendChild(kit.profileRoleChip(role, popupUiText));
            const subtitleEl = document.createElement('div');
            subtitleEl.className = 'ft-profile-dropdown-subtitle';
            subtitleEl.textContent = kit?.profileAboutLine ? kit.profileAboutLine(role, popupUiText) : buildProfileSubtitle(profilesV4, id);

            meta.appendChild(nameEl);
            meta.appendChild(subtitleEl);

            btn.appendChild(avatar);
            btn.appendChild(meta);
            if (id === current) {
                const here = document.createElement('span');
                here.className = 'ft-profile-status-chip';
                here.textContent = popupUiText('profiles.statusCurrent', 'You’re here');
                btn.appendChild(here);
            } else if (locked) {
                const pin = document.createElement('span');
                pin.className = 'ft-profile-status-chip ft-profile-status-chip--pin';
                pin.textContent = popupUiText('profiles.statusPin', 'PIN');
                btn.appendChild(pin);
            }
            btn.setAttribute('aria-label', `${getProfileName(profilesV4, id)}, ${buildProfileSubtitle(profilesV4, id)}${id === current ? `. ${popupUiText('profiles.rowCurrent', 'Current profile')}` : ''}`);

            btn.addEventListener('click', async (e) => {
                e.preventDefault();
                e.stopPropagation();
                closeProfileDropdown();
                await switchToProfile(id);
            });

            ftProfileDropdownPopup.appendChild(btn);
        };

        const accountIds = getAccountIds(profilesV4);
        const pickerTitle = document.createElement('div');
        pickerTitle.className = 'ft-picker-title';
        pickerTitle.setAttribute('role', 'presentation');
        pickerTitle.textContent = popupUiText('profiles.popupTitle', 'Switch profile');
        ftProfileDropdownPopup.appendChild(pickerTitle);
        accountIds.forEach((accountId, idx) => {
            const header = document.createElement('div');
            if (accountIds.length < 2) header.hidden = true;
            header.className = 'ft-profile-dropdown-group';
            header.setAttribute('role', 'presentation');
            const groupKey = accountId === 'default' ? 'popup.profile.groupMaster' : 'popup.profile.groupAccount';
            const groupFallback = accountId === 'default' ? '{name} (Parent)' : '{name} (Adult)';
            header.textContent = popupUiText(groupKey, groupFallback, { name: getProfileName(profilesV4, accountId) });
            ftProfileDropdownPopup.appendChild(header);

            appendProfileBtn(accountId);
            const children = getChildrenForAccount(profilesV4, accountId);
            children.forEach(childId => appendProfileBtn(childId));

            if (idx < accountIds.length - 1) {
                const sep = document.createElement('div');
                sep.className = 'ft-profile-dropdown-separator';
                sep.setAttribute('role', 'presentation');
                ftProfileDropdownPopup.appendChild(sep);
            }
        });

        // The picker's footer (Android ProfilePickerFooter): adding and managing open the options page,
        // where the existing create flow and its PIN gate run.
        const openOptions = query => {
            try {
                const api = globalThis.FT_EXT ?? globalThis.browser ?? globalThis.chrome;
                const url = api?.runtime?.getURL ? api.runtime.getURL(`html/tab-view.html?view=sync&${query}`) : `html/tab-view.html?view=sync&${query}`;
                if (typeof api?.tabs?.create === 'function') {
                    Promise.resolve(api.tabs.create({ url })).catch(() => window.open(url, '_blank'));
                } else {
                    window.open(url, '_blank');
                }
                window.close?.();
            } catch (e) { }
        };
        const activeRole = current === 'default' ? 'parent' : (getProfileType(profilesV4, current) === 'child' ? 'kids' : 'adult');
        const mascots = window.FilterTubeMascots;
        const footer = window.UIComponents?.profilePickerFooter?.({
            count: Object.keys(profiles).length, role: activeRole, selfControl: popupSelfControlSessionState?.active === true, t: popupUiText,
            kritiSrc: mascots?.showsCharacters?.(mascots.mode) ? `../assets/images/mascots/${mascots.stillImage('kritiWave')}` : '',
            onAddKids: () => openOptions('flow=create-kids'),
            onAddAdult: () => openOptions('flow=create-adult'),
            onManage: () => openOptions('flow=profiles')
        });
        if (footer) ftProfileDropdownPopup.appendChild(footer);

        positionProfileDropdown();
    }

    async function refreshProfilesUI() {
        try {
            const io = window.FilterTubeIO || {};
            if (typeof io.loadProfilesV4 !== 'function') return;
            const profilesV4 = await io.loadProfilesV4();
            profilesV4Cache = profilesV4;
            renderProfileSelector(profilesV4);
            applyLockGateIfNeeded();
            renderListModeControls();
            updateSubscriptionsShortcut();
        } catch (e) {
        }
    }


    // Switching profile during study (Android StudySwitchGate): the background decides, and reverts any
    // switch it didn't allow; this asks for the parent's PIN or says why switching waits.
    /**
     * Ask a parent: a child's answer card (Android AskParentAnswerActivity). Kriti stays warm either way;
     * a yes offers "Watch now", the parent's kind reply shows as their note. OK marks it seen.
     */
    async function renderAskParentAnswer() {
        const state = await sendRuntimeMessage({ action: 'FilterTube_AskParentState' }).catch(() => null);
        const answer = state?.isChild && Array.isArray(state.unseen) ? state.unseen[0] : null;
        document.getElementById('ftAskParentAnswerPopup')?.remove();
        if (!answer) return;
        const yes = answer.decision !== 'no';
        const name = answer.parentName || state.parentName || popupUiText('askParent.parentFallback', 'Your parent');
        const card = document.createElement('section');
        card.id = 'ftAskParentAnswerPopup';
        card.className = `ft-ask-answer ${yes ? 'is-yes' : 'is-no'}`;
        card.setAttribute('role', 'status');
        const mascots = window.FilterTubeMascots;
        if (mascots && mascots.showsCharacters(mascots.mode)) {
            const pose = document.createElement('img');
            pose.className = 'ft-ask-answer__pose';
            pose.alt = '';
            pose.setAttribute('aria-hidden', 'true');
            // AskParentUi.answerCard: happy for a yes, reading when the parent wrote a note, else facing the child.
            pose.src = `../assets/images/mascots/${mascots.stillImage(yes ? 'kritiHappy' : (answer.reply ? 'kritiReading' : 'kritiFront'))}`;
            card.appendChild(pose);
        }
        const words = document.createElement('div');
        words.className = 'ft-ask-answer__words';
        const title = document.createElement('h3');
        title.textContent = yes
            ? popupUiText('askParent.answerYes', '{name} said yes!', { name })
            : popupUiText('askParent.answerNo', 'Not this time');
        const body = document.createElement('p');
        body.textContent = !yes
            ? popupUiText('askParent.answerNoBody', '{name} said not now.', { name })
            : (answer.decision === 'channel'
                ? popupUiText('askParent.answerChannelBody', 'You can watch “{title}” now, and more from this channel.', { title: answer.title })
                : popupUiText('askParent.answerYesBody', 'You can watch “{title}” now.', { title: answer.title }));
        words.append(title, body);
        if (answer.reply) {
            // The parent's note on washed Family paper: who wrote it, then the words in the hand font.
            const note = document.createElement('div');
            note.className = 'ft-ask-answer__note';
            const from = document.createElement('span');
            from.className = 'ft-ask-answer__note-from';
            from.textContent = popupUiText('askParent.answerNote', 'A note from {name}', { name });
            const said = document.createElement('span');
            said.className = 'ft-ask-answer__note-text';
            said.textContent = answer.reply;
            note.append(from, said);
            words.appendChild(note);
        }
        const actions = document.createElement('div');
        actions.className = 'ft-ask-answer__actions';
        const done = async () => {
            await sendRuntimeMessage({ action: 'FilterTube_AskParentMarkSeen', askId: answer.id }).catch(() => null);
            card.remove();
            void renderAskParentAnswer();
        };
        if (yes && answer.videoId) {
            const watch = document.createElement('button');
            watch.type = 'button';
            watch.className = 'btn-primary';
            watch.textContent = popupUiText('askParent.answerWatch', 'Watch now');
            watch.addEventListener('click', async () => {
                await done();
                try {
                    const api = globalThis.FT_EXT ?? globalThis.browser ?? globalThis.chrome;
                    await api?.tabs?.create?.({ url: `https://www.youtube.com/watch?v=${encodeURIComponent(answer.videoId)}` });
                } catch (e) {}
            });
            actions.appendChild(watch);
        }
        const ok = document.createElement('button');
        ok.type = 'button';
        ok.className = yes && answer.videoId ? 'btn-secondary' : 'btn-primary';
        ok.textContent = popupUiText('askParent.ok', 'OK');
        ok.addEventListener('click', done);
        actions.appendChild(ok);
        words.appendChild(actions);
        card.appendChild(words);
        const anchor = document.getElementById('ftManagedTimeStatusPopup');
        if (anchor?.parentNode) anchor.parentNode.insertBefore(card, anchor);
        else document.body.prepend(card);
    }

    /**
     * Ask a parent, the parent's side: "Requests · 2" with Answer, which opens the dashboard where the
     * Requests are answered with a fresh PIN. With the toolbar badge, this stands in for the app's
     * notification (no `notifications` permission, so no extra install warning).
     */
    async function renderAskParentRequestsEntry() {
        const data = await sendRuntimeMessage({ action: 'FilterTube_AskParentInbox' }).catch(() => null);
        document.getElementById('ftAskParentRequestsPopup')?.remove();
        if (!data?.isParent) return;
        const count = ['here', 'remote', 'timeHere', 'timeRemote'].reduce((sum, key) => sum + (Array.isArray(data[key]) ? data[key].length : 0), 0);
        if (!count) return;
        const row = document.createElement('section');
        row.id = 'ftAskParentRequestsPopup';
        row.className = 'ft-ask-hub-row ft-ask-hub-row--popup';
        const words = document.createElement('span');
        words.className = 'ft-ask-hub-row__words';
        words.textContent = `${popupUiText('askParent.inboxTitle', 'Requests')} · ${count}`;
        const open = document.createElement('button');
        open.type = 'button';
        open.className = 'btn-primary';
        open.textContent = popupUiText('askParent.answer', 'Answer');
        open.addEventListener('click', () => {
            const api = globalThis.FT_EXT ?? globalThis.browser ?? globalThis.chrome;
            const url = api?.runtime?.getURL ? api.runtime.getURL('html/tab-view.html?view=dashboard') : 'html/tab-view.html?view=dashboard';
            if (typeof api?.tabs?.create === 'function') {
                Promise.resolve(api.tabs.create({ url })).catch(() => window.open(url, '_blank', 'noopener,noreferrer'));
            } else {
                window.open(url, '_blank', 'noopener,noreferrer');
            }
            try { window.close(); } catch (e) {}
        });
        row.append(words, open);
        const anchor = document.getElementById('ftManagedTimeStatusPopup');
        if (anchor?.parentNode) anchor.parentNode.insertBefore(row, anchor);
        else document.body.prepend(row);
    }

    async function passStudySwitchGate(targetId) {
        let decision = null;
        try {
            const response = await sendRuntimeMessage({ action: 'FilterTube_StudySwitchDecision', targetProfileId: targetId });
            decision = response?.ok ? response.decision : null;
        } catch (e) {
            decision = null;
        }
        if (!decision || decision.kind === 'allowed') return true;
        const timeLabel = Number.isFinite(decision.endsAt) && decision.endsAt > Date.now()
            ? new Date(decision.endsAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
            : '';
        if (decision.kind === 'needs_parent_pin' && decision.parentHasPin) {
            const pin = await showPromptModal({
                title: popupUiText('study.switch.pausedTitle', 'Profile switching is paused'),
                message: decision.parentName
                    ? popupUiText('study.switch.parentBody', '{name} can switch now with their PIN.', { name: decision.parentName })
                    : popupUiText('study.switch.parentBodyGeneric', 'A parent can switch now with their PIN.'),
                placeholder: 'PIN',
                inputType: 'password',
                confirmText: popupUiText('study.switch.withPin', 'Switch')
            });
            const normalized = normalizeString(pin);
            if (!normalized) return false;
            const auth = await sendRuntimeMessage({ action: 'FilterTube_StudySwitchAuthorize', targetProfileId: targetId, pin: normalized });
            if (auth?.ok === true) return true;
            UIComponents.showToast(auth?.reason === 'rate_limited'
                ? popupUiText('dashboard.toast.pinRateLimited', 'Too many incorrect PIN attempts. Try again later.')
                : popupUiText('study.switch.pinWrong', "That PIN didn't work. Try again."), 'error');
            return false;
        }
        if (decision.kind === 'end_gentle_first') {
            // Android StudySwitchGate: "End and switch" ends the session after its 30-second pause,
            // then switches. The other profile's own PIN is typed now; the background switches later.
            const endAndSwitch = await showPromptModal({
                title: popupUiText('study.switch.gentleTitle', 'Switch profile?'),
                message: popupUiText('study.switch.gentleBody', 'Your study session ends first. You can still cancel during a 30-second pause.'),
                inputType: 'none',
                confirmText: popupUiText('study.switch.end', 'End and switch'),
                cancelText: popupUiText('study.switch.keep', 'Keep studying')
            });
            if (endAndSwitch !== true) return false;
            const io = window.FilterTubeIO || {};
            const profilesV4 = typeof io.loadProfilesV4 === 'function' ? await io.loadProfilesV4() : null;
            if (!profilesV4) return false;
            if (requiresPinToSwitch(profilesV4, targetId) && !(await ensureProfileUnlocked(profilesV4, targetId))) return false;
            const ending = await sendRuntimeMessage({ action: 'FilterTube_StudyEndGentleThenSwitch', targetProfileId: targetId });
            UIComponents.showToast(ending?.ok
                ? popupUiText('study.switch.ending', 'Your session ends in 30 seconds. The profile switches then.')
                : popupUiText('study.error.generic', 'That didn\'t save. Try again.'), ending?.ok ? 'info' : 'error');
            return false;
        }
        UIComponents.showToast(timeLabel
            ? popupUiText('study.switch.locked', 'Other profiles open after {time}.', { time: timeLabel })
            : popupUiText('study.switch.lockedNoTime', 'Other profiles open after study.'), 'error');
        return false;
    }

    async function switchToProfile(nextProfileId) {
        if (isHandlingProfileSwitch) return;
        if (popupSelfControlSessionState?.active === true) {
            UIComponents.showToast(popupUiText('popup.profile.switchLocked',
                'Profile switching is locked until the Self-Control Session ends'), 'error');
            // Kriti holds the "Locked until <time>" sign beside the words (a still; Companion Off: words only).
            window.FilterTubeMascots?.lockedToast?.(popupSelfControlSessionState?.lockedUntil);
            return;
        }
        const targetId = normalizeString(nextProfileId);
        if (!targetId) return;
        if (!(await passStudySwitchGate(targetId))) return;

        isHandlingProfileSwitch = true;
        try {
            const io = window.FilterTubeIO || {};
            if (typeof io.loadProfilesV4 !== 'function' || typeof io.saveProfilesV4 !== 'function') {
                UIComponents.showToast(popupUiText('popup.profile.unavailable', 'Profiles unavailable'), 'error');
                return;
            }
            const profilesV4 = await io.loadProfilesV4();
            const profiles = safeObject(profilesV4?.profiles);
            if (!profiles[targetId]) {
                UIComponents.showToast(popupUiText('popup.profile.notFound', 'Profile not found'), 'error');
                return;
            }

            if (requiresPinToSwitch(profilesV4, targetId)) {
                const ok = await ensureProfileUnlocked(profilesV4, targetId);
                if (!ok) {
                    await refreshProfilesUI();
                    return;
                }
            }

            await io.saveProfilesV4({
                ...profilesV4,
                schemaVersion: 4,
                activeProfileId: targetId,
                profiles
            });

            await StateManager.loadSettings();
            await refreshProfilesUI();
            renderKeywords();
            renderChannels();
            updateCheckboxes();
            applyLockGateIfNeeded();
            // The switch moment, once the switch has landed (Android ProfileSwitchMoment): Kriti waves at most
            // three times a day, else the crayon check.
            const switchedName = normalizeString(safeObject(safeObject(profilesV4Cache?.profiles)[targetId] || profiles?.[targetId]).name);
            if (window.FilterTubeMascots?.profileSwitched && switchedName) window.FilterTubeMascots.profileSwitched(switchedName, (m, k) => UIComponents.showToast(m, k));
            else UIComponents.showToast(popupUiText('popup.profile.switched', 'Profile switched'), 'success');
        } catch (e) {
            console.warn('Popup: profile switch failed', e);
            UIComponents.showToast(popupUiText('popup.profile.switchFailed', 'Failed to switch profile'), 'error');
        } finally {
            isHandlingProfileSwitch = false;
        }
    }

    let keywordSearchValue = '';
    let channelSearchValue = '';

    // ============================================================================
    // STATE MANAGEMENT (using StateManager)
    // ============================================================================

    // Load initial settings
    await StateManager.loadSettings();
    await refreshPopupManagedTimeStatus();
    setInterval(() => {
        refreshPopupManagedTimeStatus().catch(() => {});
    }, 1000);

    // Apply theme immediately after loading
    const state = StateManager.getState();
    if (state.theme) {
        const SettingsAPI = window.FilterTubeSettings || {};
        if (SettingsAPI.applyThemePreference) {
            SettingsAPI.applyThemePreference(state.theme);
        }
    }

    // Subscribe to state changes for automatic UI updates
    StateManager.subscribe((eventType, data) => {
        console.log('Popup: State changed', eventType, data);

        // Re-render when state changes
        if (['keywordAdded', 'keywordRemoved', 'keywordUpdated', 'load', 'save'].includes(eventType)) {
            renderKeywords();
        }

        if (['channelAdded', 'channelRemoved', 'load', 'save'].includes(eventType)) {
            renderChannels();
        }

        if (eventType === 'channelUpdated') {
            const patchedVisibleChannel = popupActiveProfileType !== 'kids'
                && RenderEngine?.patchChannelListItem?.(channelListEl, data) === true;
            if (!patchedVisibleChannel && popupActiveProfileType !== 'kids') {
                renderChannels();
            }
        }

        if (eventType === 'kidsChannelUpdated' && popupActiveProfileType === 'kids') {
            const patchedVisibleKidsChannel = RenderEngine?.patchChannelListItem?.(channelListEl, data) === true;
            if (!patchedVisibleKidsChannel) renderChannels();
        }

        if (eventType === 'settingUpdated') {
            updateCheckboxes();
        }

        if (eventType === 'themeChanged') {
            // Theme is already applied by StateManager
        }

        if (eventType === 'load' || eventType === 'externalUpdate') {
            refreshProfilesUI();
            renderListModeControls();
        }
    });

    // ============================================================================
    // RENDERING (using RenderEngine)
    // ============================================================================

    function getPopupRuleTarget() {
        return StateManager.getState()?.mode === 'whitelist' ? 'allow' : 'block';
    }

    function buildPopupMainRuleTargetState(target) {
        return {
            ...StateManager.getState(),
            mode: target === 'allow' ? 'whitelist' : 'blocklist'
        };
    }

    function renderKeywords() {
        if (!keywordList) return;
        const targetList = getPopupRuleTarget();
        RenderEngine.renderKeywordList(keywordList, {
            minimal: true,
            showSearch: true,
            showSort: false,
            searchValue: keywordSearchValue,
            sortValue: 'newest',
            profile: popupActiveProfileType === 'kids' ? 'kids' : 'main',
            stateOverride: popupActiveProfileType === 'kids'
                ? null
                : buildPopupMainRuleTargetState(targetList),
            onDelete: popupActiveProfileType === 'kids'
                ? null
                : (entry) => StateManager.removeKeyword(entry.word, { targetList }),
            onToggleExact: popupActiveProfileType === 'kids'
                ? null
                : (entry) => StateManager.toggleKeywordExact(entry.word, { targetList }),
            onToggleComments: popupActiveProfileType === 'kids'
                ? null
                : (entry) => StateManager.toggleKeywordComments(entry.word, { targetList })
        });
    }

    function renderChannels() {
        if (!channelListEl) return;
        const targetList = getPopupRuleTarget();
        RenderEngine.renderChannelList(channelListEl, {
            minimal: true,
            showSearch: true,
            showSort: false,
            showNodeMapping: false,
            searchValue: channelSearchValue,
            sortValue: 'newest',
            profile: popupActiveProfileType === 'kids' ? 'kids' : 'main',
            stateOverride: popupActiveProfileType === 'kids'
                ? null
                : buildPopupMainRuleTargetState(targetList),
            onDelete: popupActiveProfileType === 'kids'
                ? null
                : (channel, index) => StateManager.removeChannel(index, { targetList })
        });
    }

    function filterContentControlsPopup() {
        const input = document.getElementById('searchContentControlsPopup');
        const q = (input?.value || '').trim().toLowerCase();
        const groups = contentControlsContainer?.querySelectorAll('[data-ft-control-group]') || [];

        groups.forEach(groupEl => {
            const groupTitle = (groupEl.getAttribute('data-ft-group-title') || '').toLowerCase();
            const groupMatches = q ? groupTitle.includes(q) : false;
            const rows = groupEl.querySelectorAll('[data-ft-control-row]');

            let anyVisible = false;
            rows.forEach(row => {
                const text = row.getAttribute('data-ft-search') || '';
                const show = !q || groupMatches || text.includes(q);
                row.style.display = show ? '' : 'none';
                if (show) anyVisible = true;
            });

            groupEl.style.display = (!q || anyVisible) ? '' : 'none';
        });
    }

    function updateCheckboxes() {
        const state = StateManager.getState();
        const locked = isUiLocked();

        contentControlCheckboxes.forEach(el => {
            const key = el.getAttribute('data-ft-setting');
            if (!key) return;
            el.checked = !!state[key];
            el.disabled = locked;
        });

        if (toggleEnabledBrandBtn) {
            const enabled = state.enabled !== false;
            toggleEnabledBrandBtn.classList.toggle('ft-enabled', enabled);
            toggleEnabledBrandBtn.classList.toggle('ft-disabled', !enabled);
            toggleEnabledBrandBtn.classList.toggle('is-locked', locked);
            toggleEnabledBrandBtn.setAttribute('aria-pressed', enabled ? 'true' : 'false');
            toggleEnabledBrandBtn.setAttribute('aria-disabled', locked ? 'true' : 'false');
            toggleEnabledBrandBtn.tabIndex = locked ? -1 : 0;
            const statusText = document.getElementById('extensionStatusText');
            if (statusText) {
                const statusKey = enabled ? 'popup.enabled' : 'popup.disabled';
                statusText.textContent = popupUiText(statusKey, enabled ? 'Enabled' : 'Disabled');
                statusText.setAttribute('data-ft-i18n', statusKey);
                statusText.classList.toggle('disabled', !enabled);
            }
        }

        updateSubscriptionsShortcut();
    }

    window.addEventListener('filtertube-ui-locale-changed', () => {
        updateCheckboxes();
        renderListModeControls();
        if (isPopupChannelAddInProgress && addChannelBtn) {
            addChannelBtn.textContent = popupUiText('popup.channel.fetching', 'Fetching...');
        }
        if (profilesV4Cache) renderProfileSelector(profilesV4Cache);
        if (lockGateEl) {
            const previousGate = lockGateEl;
            lockGateEl = null;
            previousGate.remove();
            applyLockGateIfNeeded();
        }
        refreshPopupManagedTimeStatus().catch(() => {});
    });

    // Initial render
    renderKeywords();
    renderChannels();
    updateCheckboxes();
    renderListModeControls();
    filterContentControlsPopup();
    await refreshProfilesUI();
    updateSubscriptionsShortcut();
    void renderAskParentAnswer();
    void renderAskParentRequestsEntry();

    if (ftProfileBadgeBtnPopup && ftProfileDropdownPopup) {
        closeProfileDropdown();
        ftProfileBadgeBtnPopup.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            toggleProfileDropdown();
        });

        document.addEventListener('click', (e) => {
            if (!ftProfileMenuPopup) {
                closeProfileDropdown();
                return;
            }
            if (ftProfileMenuPopup.contains(e.target)) return;
            closeProfileDropdown();
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                closeProfileDropdown();
            }
        });
    }

    // ============================================================================
    // EVENT HANDLERS
    // ============================================================================

    if (searchKeywordsPopup) {
        searchKeywordsPopup.addEventListener('input', () => {
            keywordSearchValue = searchKeywordsPopup.value || '';
            renderKeywords();
        });
    }

    if (searchChannelsPopup) {
        searchChannelsPopup.addEventListener('input', () => {
            channelSearchValue = searchChannelsPopup.value || '';
            renderChannels();
        });
    }

    const searchContentControlsPopup = document.getElementById('searchContentControlsPopup');
    if (searchContentControlsPopup) {
        searchContentControlsPopup.addEventListener('input', () => {
            filterContentControlsPopup();
        });
    }

    // Add keyword
    if (addKeywordBtn) {
        addKeywordBtn.addEventListener('click', async () => {
            const word = (newKeywordInput?.value || '').trim();
            if (!word) return;

            const success = popupActiveProfileType === 'kids'
                ? await StateManager.addKidsKeyword(word)
                : await StateManager.addKeyword(word, {
                    targetList: getPopupRuleTarget()
                });
            if (success) {
                if (newKeywordInput) newKeywordInput.value = '';
                UIComponents.flashButtonSuccess(addKeywordBtn, popupUiText('popup.rule.added', 'Added!'), 1200);
            }
        });
    }

    if (newKeywordInput) {
        newKeywordInput.addEventListener('keypress', (event) => {
            if (event.key === 'Enter' && addKeywordBtn) {
                addKeywordBtn.click();
            }
        });
    }

    // Add channel
    if (addChannelBtn) {
        addChannelBtn.addEventListener('click', async () => {
            const input = (channelInput?.value || '').trim();
            if (!input) return;

            isPopupChannelAddInProgress = true;
            addChannelBtn.textContent = popupUiText('popup.channel.fetching', 'Fetching...');
            addChannelBtn.disabled = true;

            try {
                const result = popupActiveProfileType === 'kids'
                    ? await StateManager.addKidsChannel(input)
                    : await StateManager.addChannel(input, {
                        targetList: getPopupRuleTarget()
                    });

                if (result.success) {
                    if (channelInput) channelInput.value = '';
                    // Reset button text BEFORE flashing success message
                    isPopupChannelAddInProgress = false;
                    addChannelBtn.textContent = popupUiText('popup.addRule', 'Add');
                    addChannelBtn.disabled = false;
                    UIComponents.flashButtonSuccess(addChannelBtn, popupUiText('popup.rule.added', 'Added!'), 1200);
                } else {
                    isPopupChannelAddInProgress = false;
                    addChannelBtn.textContent = popupUiText('popup.addRule', 'Add');
                    addChannelBtn.disabled = false;
                    alert(popupChannelErrorText(result.error));
                }
            } catch (error) {
                isPopupChannelAddInProgress = false;
                addChannelBtn.textContent = popupUiText('popup.addRule', 'Add');
                addChannelBtn.disabled = false;
                alert(popupChannelErrorText(error?.message));
            } finally {
                isPopupChannelAddInProgress = false;
            }
        });
    }

    if (channelInput) {
        channelInput.addEventListener('keypress', (event) => {
            if (event.key === 'Enter' && addChannelBtn) {
                addChannelBtn.click();
            }
        });
    }

    // Checkbox handlers
    contentControlCheckboxes.forEach(el => {
        el.addEventListener('change', async () => {
            if (isUiLocked()) {
                updateCheckboxes();
                return;
            }
            const key = el.getAttribute('data-ft-setting');
            if (!key) return;
            await StateManager.updateSetting(key, el.checked);
        });
    });

    // Open in tab
    if (openInTabBtn) {
        openInTabBtn.addEventListener('click', () => {
            const api = globalThis.FT_EXT ?? globalThis.browser ?? globalThis.chrome;
            const url = api?.runtime?.getURL ? api.runtime.getURL('html/tab-view.html') : 'html/tab-view.html';
            if (typeof api?.tabs?.create === 'function') {
                try {
                    Promise.resolve(api.tabs.create({ url })).catch(() => {
                        window.open(url, '_blank', 'noopener,noreferrer');
                    });
                } catch (e) {
                    window.open(url, '_blank', 'noopener,noreferrer');
                }
            } else {
                window.open(url, '_blank', 'noopener,noreferrer');
            }
        });
    }

    if (toggleEnabledBrandBtn) {
        const handleToggle = async () => {
            if (isUiLocked()) {
                updateCheckboxes();
                UIComponents.showToast(popupUiText('popup.profile.unlockRequired',
                    'Unlock profile to change filtering state'), 'error');
                return;
            }
            const state = StateManager.getState();
            const enabled = state.enabled !== false;
            await StateManager.updateSetting('enabled', !enabled);
            updateCheckboxes();
        };

        toggleEnabledBrandBtn.addEventListener('click', async () => {
            await handleToggle();
        });
        toggleEnabledBrandBtn.addEventListener('keydown', async (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                await handleToggle();
            }
        });
    }
});
