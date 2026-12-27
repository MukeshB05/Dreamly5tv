import { useMemo, useRef, useState } from 'react';
import { CATEGORIES, getChannelNumber } from '../data/categories';
import type { Channel, ChannelSource, DrmScheme } from '../types';
import {
  downloadTextFile,
  sanitizeChannelList,
  saveChannelsTsToServer,
  type StorageBackend,
} from '../utils/channelStore';
import {
  detectStreamType,
  getPrimarySourceTypes,
  hasCustomHeaders,
  hasSourceDrm,
  isSafeImageSrc,
  validateChannelInput,
  type StreamType,
} from '../utils/channelValidation';
import { parseM3uText } from '../utils/m3uParser';
import {
  DRM_SCHEME_OPTIONS,
  USER_AGENT_PRESETS,
  detectUserAgentPreset,
  resolveUserAgentValue,
  type UserAgentPresetId,
} from '../utils/streamPresets';
import { decryptChannelSources, hasEncryptedSource } from '../utils/urlCrypto';
import { ChannelThumb } from './ChannelThumb';
import { StreamPreviewPlayer } from './StreamPreviewPlayer';

interface SourceDraft {
  id: string;
  name: string;
  url: string;
  type: StreamType;
  drmScheme: DrmScheme;
  drmLicenseUrl: string;
  kid: string;
  key: string;
  cookie: string;
  origin: string;
  referer: string;
  uaPreset: UserAgentPresetId;
  userAgent: string;
}

interface AddChannelPageProps {
  channels: Channel[];
  backend: StorageBackend;
  onSaveChannels: (next: Channel[]) => Promise<{ ok: boolean; backend: StorageBackend; message: string }>;
  onResetChannels: () => void;
  onBackToPlayer: () => void;
  onPlayChannelInPlayer: (channel: Channel) => void;
}

const SELECTABLE_CATEGORIES = CATEGORIES.filter((c) => c.value !== 'all');

let draftIdSeq = 1;
function makeSourceDraft(partial?: Partial<SourceDraft>, index = 0): SourceDraft {
  const uaRaw = partial?.userAgent ?? '';
  const uaPreset = partial?.uaPreset ?? detectUserAgentPreset(uaRaw);
  return {
    id: `src-${draftIdSeq++}`,
    name: partial?.name ?? `Server ${index + 1}`,
    url: partial?.url ?? '',
    type: partial?.type ?? 'hls',
    drmScheme: partial?.drmScheme ?? 'clearkey',
    drmLicenseUrl: partial?.drmLicenseUrl ?? '',
    kid: partial?.kid ?? '',
    key: partial?.key ?? '',
    cookie: partial?.cookie ?? '',
    origin: partial?.origin ?? '',
    referer: partial?.referer ?? '',
    uaPreset,
    userAgent: uaPreset === 'custom' ? uaRaw : '',
  };
}

function buildSourceHeaders(draft: SourceDraft): ChannelSource['headers'] | undefined {
  const origin = draft.origin.trim();
  const referer = draft.referer.trim();
  const cookie = draft.cookie.trim();
  const userAgent = resolveUserAgentValue(draft.uaPreset, draft.userAgent);
  if (!origin && !referer && !userAgent && !cookie) return undefined;
  return {
    ...(origin ? { origin } : {}),
    ...(referer ? { referer } : {}),
    ...(userAgent ? { userAgent } : {}),
    ...(cookie ? { cookie } : {}),
  };
}

function buildSourceDrm(draft: SourceDraft): ChannelSource['drm'] | undefined {
  if (draft.type !== 'dash') return undefined;
  const licenseUrl = draft.drmLicenseUrl.trim();
  const kid = draft.drmScheme === 'clearkey' ? draft.kid.trim() : '';
  const key = draft.drmScheme === 'clearkey' ? draft.key.trim() : '';
  if (!licenseUrl && !kid && !key) return undefined;
  return {
    scheme: draft.drmScheme,
    ...(licenseUrl ? { licenseUrl } : {}),
    ...(kid || key ? { kid, key } : {}),
  };
}

function channelToSourceDrafts(channel: Channel): SourceDraft[] {
  if (!channel.sources || channel.sources.length === 0) {
    return [makeSourceDraft({}, 0)];
  }
  return channel.sources.map((src, i) => {
    const rawType = (src.type || detectStreamType(src.url || '')).toLowerCase();
    const type: StreamType = rawType === 'dash' || rawType === 'embed' ? rawType : 'hls';
    const rawScheme = src.drm?.scheme;
    const drmScheme: DrmScheme =
      rawScheme === 'widevine' || rawScheme === 'playready' ? rawScheme : 'clearkey';
    const rawUa = src.headers?.userAgent || '';
    const uaPreset = detectUserAgentPreset(rawUa);
    return makeSourceDraft(
      {
        name: src.name || `Server ${i + 1}`,
        url: src.url || '',
        type,
        drmScheme,
        drmLicenseUrl: src.drm?.licenseUrl || '',
        kid: src.drm?.kid || '',
        key: src.drm?.key || '',
        cookie: src.headers?.cookie || '',
        origin: src.headers?.origin || '',
        referer: src.headers?.referer || '',
        uaPreset,
        userAgent: uaPreset === 'custom' ? rawUa : '',
      },
      i,
    );
  });
}

function normalizeCategoriesList(cat?: string | string[]): string[] {
  if (!cat) return [];
  return Array.isArray(cat) ? cat.filter(Boolean) : [cat];
}

export function AddChannelPage({
  channels,
  backend,
  onSaveChannels,
  onResetChannels,
  onBackToPlayer,
  onPlayChannelInPlayer,
}: AddChannelPageProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const formTopRef = useRef<HTMLDivElement | null>(null);
  const editSeqRef = useRef(0);

  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [m3uText, setM3uText] = useState('');
  const [name, setName] = useState('');
  const [number, setNumber] = useState('');
  const [tvgId, setTvgId] = useState('');
  const [description, setDescription] = useState('');
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [customCategory, setCustomCategory] = useState('');
  const [img, setImg] = useState('');
  const [imgFallback, setImgFallback] = useState('');
  const [sources, setSources] = useState<SourceDraft[]>(() => [makeSourceDraft({}, 0)]);

  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isSavingTs, setIsSavingTs] = useState(false);
  const [encryptOnSave, setEncryptOnSave] = useState(true);

  const [listSearch, setListSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | StreamType>('all');
  const [confirmDeleteIdx, setConfirmDeleteIdx] = useState<number | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  const [previewState, setPreviewState] = useState<{
    source: ChannelSource | null;
    channelName: string;
  }>({ source: null, channelName: '' });

  const stats = useMemo(() => {
    let hls = 0;
    let dash = 0;
    let embed = 0;
    let drm = 0;
    for (const ch of channels) {
      const types = getPrimarySourceTypes(ch);
      if (types.includes('hls')) hls++;
      if (types.includes('dash')) dash++;
      if (types.includes('embed')) embed++;
      if ((ch.sources || []).some((s) => hasSourceDrm(s))) drm++;
    }
    return { total: channels.length, hls, dash, embed, drm };
  }, [channels]);

  const filteredRows = useMemo(() => {
    const q = listSearch.trim().toLowerCase();
    return channels
      .map((channel, index) => ({
        channel,
        index,
        channelNumber: getChannelNumber(channel, index),
        types: getPrimarySourceTypes(channel),
      }))
      .filter((row) => {
        if (typeFilter !== 'all' && !row.types.includes(typeFilter)) return false;
        if (!q) return true;
        const cats = normalizeCategoriesList(row.channel.category).join(' ').toLowerCase();
        return (
          (row.channel.name || '').toLowerCase().includes(q) ||
          row.channelNumber.toLowerCase().includes(q) ||
          cats.includes(q) ||
          (row.channel.description || '').toLowerCase().includes(q) ||
          (row.channel.tvgId || '').toLowerCase().includes(q)
        );
      });
  }, [channels, listSearch, typeFilter]);

  const resetForm = () => {
    editSeqRef.current += 1;
    setEditingIndex(null);
    setM3uText('');
    setName('');
    setNumber('');
    setTvgId('');
    setDescription('');
    setSelectedCategories([]);
    setCustomCategory('');
    setImg('');
    setImgFallback('');
    setSources([makeSourceDraft({}, 0)]);
  };

  const handleParseM3u = () => {
    const { entries, error } = parseM3uText(m3uText);
    if (error || entries.length === 0) {
      setFeedback({ kind: 'error', text: error || 'Could not parse M3U entry.' });
      return;
    }

    const entry = entries[0];
    if (entry.name) setName(entry.name);
    if (entry.number) setNumber(entry.number);
    if (entry.tvgId) setTvgId(entry.tvgId);
    if (entry.img) setImg(entry.img);
    if (entry.imgFallback) setImgFallback(entry.imgFallback);

    if (entry.categories.length > 0) {
      const presetByLower = new Map(SELECTABLE_CATEGORIES.map((c) => [c.value.toLowerCase(), c.value]));
      const matchedPresets: string[] = [];
      const customCats: string[] = [];
      for (const cat of entry.categories) {
        const preset = presetByLower.get(cat.toLowerCase());
        if (preset) matchedPresets.push(preset);
        else customCats.push(cat);
      }
      setSelectedCategories(Array.from(new Set(matchedPresets)));
      setCustomCategory(customCats.join(', '));
    }

    const rawUa = entry.headers?.userAgent || '';
    const uaPreset = detectUserAgentPreset(rawUa);
    const parsedDraft = makeSourceDraft(
      {
        name: sources[0]?.name || 'Server 1',
        url: entry.url,
        type: entry.type,
        drmScheme: entry.drm?.scheme || 'clearkey',
        drmLicenseUrl: entry.drm?.licenseUrl || '',
        kid: entry.drm?.kid || '',
        key: entry.drm?.key || '',
        cookie: entry.headers?.cookie || '',
        origin: entry.headers?.origin || '',
        referer: entry.headers?.referer || '',
        uaPreset,
        userAgent: uaPreset === 'custom' ? rawUa : '',
      },
      0,
    );
    setSources((prev) => (prev.length > 1 ? [parsedDraft, ...prev.slice(1)] : [parsedDraft]));

    const headerCount = [
      entry.headers?.origin,
      entry.headers?.referer,
      entry.headers?.userAgent,
      entry.headers?.cookie,
    ].filter(Boolean).length;
    const extraNote = entries.length > 1 ? ` (Loaded first of ${entries.length} entries.)` : '';
    const hdrNote = headerCount > 0 ? ` ${headerCount} HTTP header${headerCount === 1 ? '' : 's'} detected.` : '';
    setFeedback({
      kind: 'success',
      text: `Filled form from M3U${entry.name ? ` ("${entry.name}")` : ''}.${hdrNote}${extraNote}`,
    });
  };

  const toggleCategory = (catValue: string) => {
    setSelectedCategories((prev) =>
      prev.includes(catValue) ? prev.filter((c) => c !== catValue) : [...prev, catValue],
    );
  };

  const updateSource = (id: string, patch: Partial<SourceDraft>) => {
    setSources((prev) =>
      prev.map((src) => {
        if (src.id !== id) return src;
        const next = { ...src, ...patch };
        if (patch.url !== undefined && !patch.type && patch.url.trim()) {
          const detected = detectStreamType(patch.url);
          if (detected === 'dash' || detected === 'embed' || detected === 'hls') {
            next.type = detected;
          }
        }
        return next;
      }),
    );
  };

  const addSource = () => {
    setSources((prev) => [...prev, makeSourceDraft({}, prev.length)]);
  };

  const removeSource = (id: string) => {
    setSources((prev) => (prev.length <= 1 ? prev : prev.filter((s) => s.id !== id)));
  };

  const testSourceDraft = (draft: SourceDraft) => {
    const headers = buildSourceHeaders(draft);
    const drm = buildSourceDrm(draft);
    const src: ChannelSource = {
      name: draft.name.trim() || 'Preview',
      url: draft.url.trim(),
      type: draft.type,
      ...(drm ? { drm } : {}),
      ...(headers ? { headers } : {}),
    };
    setPreviewState({ source: src, channelName: name.trim() || 'Draft channel' });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    const extraCats = customCategory
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean);
    const mergedCategories = Array.from(new Set([...selectedCategories, ...extraCats]));

    const draftChannel: Partial<Channel> = {
      name,
      number: number.trim() || undefined,
      tvgId: tvgId.trim() || undefined,
      description,
      category: mergedCategories,
      img: img.trim() || undefined,
      imgFallback: imgFallback.trim() || undefined,
      sources: sources.map((s, i) => {
        const headers = buildSourceHeaders(s);
        const drm = buildSourceDrm(s);
        return {
          name: s.name.trim() || `Server ${i + 1}`,
          url: s.url.trim(),
          type: s.type,
          ...(drm ? { drm } : {}),
          ...(headers ? { headers } : {}),
        };
      }),
    };

    const { channel, error } = validateChannelInput(draftChannel);
    if (error || !channel) {
      setFeedback({ kind: 'error', text: error || 'Invalid channel details.' });
      return;
    }

    const nextList =
      editingIndex !== null
        ? channels.map((item, idx) => (idx === editingIndex ? channel : item))
        : [...channels, channel];

    setIsSaving(true);
    const result = await onSaveChannels(nextList);
    setIsSaving(false);

    if (!result.ok) {
      setFeedback({ kind: 'error', text: result.message });
      return;
    }

    setFeedback({
      kind: 'success',
      text:
        editingIndex !== null
          ? `Updated "${channel.name}". ${result.message}`
          : `Added "${channel.name}". ${result.message}`,
    });
    resetForm();
  };

  const handleEdit = async (idx: number) => {
    const ch = channels[idx];
    if (!ch) return;
    const seq = ++editSeqRef.current;
    setEditingIndex(idx);
    setM3uText('');
    setName(ch.name || '');
    setNumber(ch.number !== undefined ? String(ch.number) : '');
    setTvgId(ch.tvgId || '');
    setDescription(ch.description || '');
    const allCats = normalizeCategoriesList(ch.category);
    const presetValues = new Set(SELECTABLE_CATEGORIES.map((c) => c.value));
    setSelectedCategories(allCats.filter((c) => presetValues.has(c)));
    setCustomCategory(allCats.filter((c) => !presetValues.has(c)).join(', '));
    setImg(ch.img || '');
    setImgFallback(ch.imgFallback || '');
    const decryptedSources = await decryptChannelSources(ch.sources || []);
    if (seq !== editSeqRef.current) return;
    setSources(channelToSourceDrafts({ ...ch, sources: decryptedSources }));
    setFeedback(null);
    setConfirmDeleteIdx(null);
    formTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleDelete = async (idx: number) => {
    const target = channels[idx];
    if (!target) return;
    const nextList = channels.filter((_, i) => i !== idx);
    if (nextList.length === 0) {
      setFeedback({ kind: 'error', text: 'At least one channel must remain.' });
      setConfirmDeleteIdx(null);
      return;
    }
    const result = await onSaveChannels(nextList);
    setConfirmDeleteIdx(null);
    if (editingIndex === idx) resetForm();
    setFeedback({
      kind: result.ok ? 'success' : 'error',
      text: result.ok ? `Removed "${target.name}". ${result.message}` : result.message,
    });
  };

  const handleMove = async (idx: number, direction: -1 | 1) => {
    const swapIdx = idx + direction;
    if (swapIdx < 0 || swapIdx >= channels.length) return;
    const nextList = [...channels];
    [nextList[idx], nextList[swapIdx]] = [nextList[swapIdx], nextList[idx]];
    const result = await onSaveChannels(nextList);
    if (!result.ok) {
      setFeedback({ kind: 'error', text: result.message });
    }
    if (editingIndex === idx) setEditingIndex(swapIdx);
    else if (editingIndex === swapIdx) setEditingIndex(idx);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const list = sanitizeChannelList(Array.isArray(parsed) ? parsed : parsed?.channels);
      if (!list || list.length === 0) {
        setFeedback({ kind: 'error', text: 'No valid channels found in that JSON file.' });
        return;
      }
      const result = await onSaveChannels(list);
      setFeedback({
        kind: result.ok ? 'success' : 'error',
        text: result.ok ? `Imported ${list.length} channels. ${result.message}` : result.message,
      });
    } catch {
      setFeedback({ kind: 'error', text: 'Could not read that file. Upload a valid JSON array.' });
    }
  };

  const handleExportJson = () => {
    downloadTextFile('channels.json', JSON.stringify(channels, null, 2), 'application/json');
    setFeedback({ kind: 'success', text: 'Downloaded channels.json.' });
  };

  const handleSaveChannelsTs = async () => {
    setFeedback(null);
    setIsSavingTs(true);
    const result = await saveChannelsTsToServer(channels, encryptOnSave);
    setIsSavingTs(false);
    setFeedback({
      kind: result.ok ? 'success' : 'error',
      text: result.message,
    });
  };

  const safePreviewLogo = img.trim() && isSafeImageSrc(img.trim()) ? img.trim() : '';

  return (
    <div className="ac-page">
      <header className="ac-header">
        <div className="ac-brand">
          <img src="/image/dreamly5-logo.webp" alt="Dreamly5 LIVE TV" className="ac-brand-logo" />
          <div>
            <h1>Add Channel Dashboard</h1>
            <p className="ac-subtitle">
              Manage HLS, DASH (ClearKey DRM), and Embed channels ·{' '}
              {backend === 'server' ? 'Connected to localhost server' : 'Browser storage'}
            </p>
          </div>
        </div>
        <div className="ac-header-actions">
          <label className="ac-encrypt-toggle" title="Encrypt source URLs with AES-256-GCM when saving channels.ts">
            <input
              type="checkbox"
              checked={encryptOnSave}
              onChange={(e) => setEncryptOnSave(e.target.checked)}
            />
            <span>Encrypt URLs</span>
          </label>
          <button
            type="button"
            className="ac-btn ac-btn-ghost"
            onClick={handleSaveChannelsTs}
            disabled={isSavingTs}
          >
            <i className="fas fa-save" /> {isSavingTs ? 'Saving...' : 'Save channels.ts'}
          </button>
          <button type="button" className="ac-btn ac-btn-primary" onClick={onBackToPlayer}>
            <i className="fas fa-arrow-left" /> Back to Player
          </button>
        </div>
      </header>

      <section className="ac-stats" aria-label="Channel statistics">
        <div className="ac-stat">
          <span className="ac-stat-label">Total Channels</span>
          <strong className="ac-stat-value">{stats.total}</strong>
        </div>
        <div className="ac-stat">
          <span className="ac-stat-label">HLS Streams</span>
          <strong className="ac-stat-value">{stats.hls}</strong>
        </div>
        <div className="ac-stat">
          <span className="ac-stat-label">DASH Streams</span>
          <strong className="ac-stat-value">{stats.dash}</strong>
        </div>
        <div className="ac-stat">
          <span className="ac-stat-label">Embed Players</span>
          <strong className="ac-stat-value">{stats.embed}</strong>
        </div>
        <div className="ac-stat">
          <span className="ac-stat-label">ClearKey DRM</span>
          <strong className="ac-stat-value">{stats.drm}</strong>
        </div>
      </section>

      {feedback && (
        <div className={`ac-feedback ac-feedback-${feedback.kind}`} role="status">
          <span>
            <i className={`fas ${feedback.kind === 'success' ? 'fa-check-circle' : 'fa-exclamation-circle'}`} />{' '}
            {feedback.text}
          </span>
          <button
            type="button"
            className="ac-feedback-close"
            aria-label="Dismiss message"
            onClick={() => setFeedback(null)}
          >
            <i className="fas fa-times" />
          </button>
        </div>
      )}

      <main className="ac-layout">
        {/* Left: Add / Edit Form */}
        <section className="ac-card" ref={formTopRef}>
          <div className="ac-card-header">
            <h2>{editingIndex !== null ? `Edit Channel #${editingIndex + 1}` : 'Add New Channel'}</h2>
            {editingIndex !== null && (
              <button type="button" className="ac-btn ac-btn-ghost ac-btn-xs" onClick={resetForm}>
                Cancel Edit
              </button>
            )}
          </div>

          <form onSubmit={handleSubmit} className="ac-form">
            <div className="ac-m3u-box">
              <div className="ac-m3u-header">
                <span>
                  <i className="fas fa-file-import" aria-hidden="true" /> Paste M3U / #EXTINF Entry
                </span>
                <div className="ac-source-actions">
                  {m3uText && (
                    <button
                      type="button"
                      className="ac-btn ac-btn-ghost ac-btn-xs"
                      onClick={() => setM3uText('')}
                    >
                      Clear
                    </button>
                  )}
                  <button
                    type="button"
                    className="ac-btn ac-btn-primary ac-btn-xs"
                    onClick={handleParseM3u}
                  >
                    <i className="fas fa-magic" /> Parse &amp; Fill
                  </button>
                </div>
              </div>
              <textarea
                className="ac-m3u-textarea"
                rows={4}
                spellCheck={false}
                placeholder={'#EXTINF:-1 tvg-id="..." tvg-name="..." tvg-logo="https://..." group-title="Sony LIV" group-logo="https://...",Channel Name\n#EXTVLCOPT:http-origin=https://...\n#EXTVLCOPT:http-referrer=https://...\n#EXTVLCOPT:http-user-agent=Mozilla/5.0 ...\n308\nhttps://example.com/master.m3u8'}
                value={m3uText}
                onChange={(e) => setM3uText(e.target.value)}
              />
            </div>

            <div className="ac-grid-2">
              <label className="ac-field">
                <span>Channel Name *</span>
                <input
                  type="text"
                  required
                  placeholder="e.g. Sun TV HD"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>

              <label className="ac-field">
                <span>Channel Number (optional)</span>
                <input
                  type="text"
                  inputMode="numeric"
                  placeholder={`Auto (${channels.length + 1})`}
                  value={number}
                  onChange={(e) => setNumber(e.target.value)}
                />
              </label>
            </div>

            <div className="ac-grid-2">
              <label className="ac-field">
                <span>TVG ID (optional)</span>
                <input
                  type="text"
                  placeholder="e.g. ten3-hd.sonyliv"
                  value={tvgId}
                  onChange={(e) => setTvgId(e.target.value)}
                />
              </label>

              <label className="ac-field">
                <span>Language / Description</span>
                <input
                  type="text"
                  placeholder="e.g. Tamil, Malayalam, English"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </label>
            </div>

            <label className="ac-field">
              <span>Custom Category / Group Title (comma-separated)</span>
              <input
                type="text"
                placeholder="e.g. Sony LIV, Sports"
                value={customCategory}
                onChange={(e) => setCustomCategory(e.target.value)}
              />
            </label>

            <div className="ac-field">
              <span>Categories</span>
              <div className="ac-cat-grid">
                {SELECTABLE_CATEGORIES.map((cat) => (
                  <button
                    key={cat.value}
                    type="button"
                    className={`ac-cat-chip${selectedCategories.includes(cat.value) ? ' active' : ''}`}
                    onClick={() => toggleCategory(cat.value)}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="ac-logo-row">
              <div className="ac-logo-preview">
                {safePreviewLogo ? (
                  <img src={safePreviewLogo} alt="Logo preview" />
                ) : (
                  <i className="fas fa-tv" aria-hidden="true" />
                )}
              </div>
              <div className="ac-logo-fields">
                <label className="ac-field">
                  <span>Logo Path or URL</span>
                  <input
                    type="text"
                    placeholder="/image/logos/my-channel.webp or https://..."
                    value={img}
                    onChange={(e) => setImg(e.target.value)}
                  />
                </label>
                <label className="ac-field">
                  <span>Fallback Logo URL (optional)</span>
                  <input
                    type="text"
                    placeholder="https://..."
                    value={imgFallback}
                    onChange={(e) => setImgFallback(e.target.value)}
                  />
                </label>
              </div>
            </div>

            <div className="ac-sources-section">
              <div className="ac-sources-header">
                <span>Stream Sources (HLS / DASH / Embed)</span>
                <button type="button" className="ac-btn ac-btn-ghost ac-btn-xs" onClick={addSource}>
                  <i className="fas fa-plus" /> Add Server
                </button>
              </div>

              {sources.map((src, idx) => (
                <div className="ac-source-box" key={src.id}>
                  <div className="ac-source-top">
                    <span className="ac-source-idx">Server {idx + 1}</span>
                    <div className="ac-source-actions">
                      <button
                        type="button"
                        className="ac-btn ac-btn-ghost ac-btn-xs"
                        onClick={() => testSourceDraft(src)}
                        title="Test this stream in preview"
                      >
                        <i className="fas fa-play" /> Test
                      </button>
                      {sources.length > 1 && (
                        <button
                          type="button"
                          className="ac-btn ac-btn-danger ac-btn-xs"
                          onClick={() => removeSource(src.id)}
                          aria-label={`Remove Server ${idx + 1}`}
                        >
                          <i className="fas fa-trash" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="ac-grid-2">
                    <label className="ac-field">
                      <span>Server Name</span>
                      <input
                        type="text"
                        placeholder={`Server ${idx + 1}`}
                        value={src.name}
                        onChange={(e) => updateSource(src.id, { name: e.target.value })}
                      />
                    </label>

                    <label className="ac-field">
                      <span>Stream Type</span>
                      <select
                        value={src.type}
                        onChange={(e) =>
                          updateSource(src.id, { type: e.target.value as StreamType })
                        }
                      >
                        <option value="hls">HLS (.m3u8)</option>
                        <option value="dash">DASH (.mpd)</option>
                        <option value="embed">Embed (iframe)</option>
                      </select>
                    </label>
                  </div>

                  <label className="ac-field">
                    <span>Media Stream URL *</span>
                    <input
                      type="url"
                      required
                      placeholder={
                        src.type === 'dash'
                          ? 'https://example.com/stream.mpd'
                          : src.type === 'embed'
                            ? 'https://example.com/embed/channel'
                            : 'https://example.com/live.m3u8'
                      }
                      value={src.url}
                      onChange={(e) => updateSource(src.id, { url: e.target.value })}
                    />
                  </label>

                  {src.type !== 'embed' && (
                    <>
                      <label className="ac-field">
                        <span>Cookie Value</span>
                        <input
                          type="text"
                          placeholder="hdnea=... or session=..."
                          value={src.cookie}
                          onChange={(e) => updateSource(src.id, { cookie: e.target.value })}
                        />
                      </label>

                      <div className="ac-grid-2">
                        <label className="ac-field">
                          <span>Referer Value</span>
                          <input
                            type="url"
                            placeholder="https://www.sonyliv.com/"
                            value={src.referer}
                            onChange={(e) => updateSource(src.id, { referer: e.target.value })}
                          />
                        </label>
                        <label className="ac-field">
                          <span>Origin Value</span>
                          <input
                            type="url"
                            placeholder="https://www.sonyliv.com"
                            value={src.origin}
                            onChange={(e) => updateSource(src.id, { origin: e.target.value })}
                          />
                        </label>
                      </div>

                      {src.type === 'dash' && (
                        <label className="ac-field">
                          <span>DRM License URL</span>
                          <input
                            type="url"
                            placeholder="https://license.example.com/..."
                            value={src.drmLicenseUrl}
                            onChange={(e) => updateSource(src.id, { drmLicenseUrl: e.target.value })}
                          />
                        </label>
                      )}

                      <div className={src.type === 'dash' ? 'ac-grid-2' : 'ac-field'}>
                        <label className="ac-field">
                          <span>UserAgent</span>
                          <select
                            value={src.uaPreset}
                            onChange={(e) =>
                              updateSource(src.id, { uaPreset: e.target.value as UserAgentPresetId })
                            }
                          >
                            {USER_AGENT_PRESETS.map((preset) => (
                              <option key={preset.id} value={preset.id}>
                                {preset.label}
                              </option>
                            ))}
                          </select>
                        </label>

                        {src.type === 'dash' && (
                          <label className="ac-field">
                            <span>DrmScheme</span>
                            <select
                              value={src.drmScheme}
                              onChange={(e) =>
                                updateSource(src.id, { drmScheme: e.target.value as DrmScheme })
                              }
                            >
                              {DRM_SCHEME_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </label>
                        )}
                      </div>

                      {src.uaPreset === 'custom' && (
                        <label className="ac-field">
                          <span>Custom User-Agent</span>
                          <input
                            type="text"
                            placeholder="Mozilla/5.0 (Windows NT 10.0; Win64; x64) ..."
                            value={src.userAgent}
                            onChange={(e) => updateSource(src.id, { userAgent: e.target.value })}
                          />
                        </label>
                      )}

                      {src.type === 'dash' && src.drmScheme === 'clearkey' && (
                        <div className="ac-grid-2 ac-drm-fields">
                          <label className="ac-field">
                            <span>ClearKey KID (optional)</span>
                            <input
                              type="text"
                              placeholder="32-char hex key ID"
                              value={src.kid}
                              onChange={(e) => updateSource(src.id, { kid: e.target.value })}
                            />
                          </label>
                          <label className="ac-field">
                            <span>ClearKey Key (optional)</span>
                            <input
                              type="text"
                              placeholder="32-char hex key"
                              value={src.key}
                              onChange={(e) => updateSource(src.id, { key: e.target.value })}
                            />
                          </label>
                        </div>
                      )}

                      <p className="ac-headers-note">
                        Cookie, Referer, Origin, and UserAgent are forwarded by the built-in stream
                        proxy when playing in Chrome or other browsers (requires the Node/Express or
                        dev server).
                      </p>
                    </>
                  )}
                </div>
              ))}
            </div>

            <div className="ac-form-footer">
              <button type="submit" className="ac-btn ac-btn-primary" disabled={isSaving}>
                <i className="fas fa-save" />{' '}
                {isSaving
                  ? 'Saving...'
                  : editingIndex !== null
                    ? 'Update Channel'
                    : 'Add Channel'}
              </button>
              <button type="button" className="ac-btn ac-btn-ghost" onClick={resetForm}>
                Clear Form
              </button>
            </div>
          </form>
        </section>

        {/* Right: Preview + Channel Manager */}
        <div className="ac-right-col">
          <StreamPreviewPlayer
            source={previewState.source}
            channelName={previewState.channelName}
            onClose={() => setPreviewState({ source: null, channelName: '' })}
          />

          <section className="ac-card ac-list-card">
            <div className="ac-card-header ac-list-header">
              <h2>Channels ({filteredRows.length})</h2>
              <div className="ac-toolbar">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/json,.json"
                  hidden
                  onChange={handleImportFile}
                />
                <button
                  type="button"
                  className="ac-btn ac-btn-ghost ac-btn-xs"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <i className="fas fa-upload" /> Import
                </button>
                <button
                  type="button"
                  className="ac-btn ac-btn-ghost ac-btn-xs"
                  onClick={handleExportJson}
                >
                  <i className="fas fa-download" /> JSON
                </button>
                {confirmReset ? (
                  <>
                    <button
                      type="button"
                      className="ac-btn ac-btn-danger ac-btn-xs"
                      onClick={() => {
                        onResetChannels();
                        setConfirmReset(false);
                        resetForm();
                        setFeedback({ kind: 'success', text: 'Reset to default channel list.' });
                      }}
                    >
                      Confirm Reset
                    </button>
                    <button
                      type="button"
                      className="ac-btn ac-btn-ghost ac-btn-xs"
                      onClick={() => setConfirmReset(false)}
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="ac-btn ac-btn-ghost ac-btn-xs"
                    onClick={() => setConfirmReset(true)}
                  >
                    <i className="fas fa-undo" /> Reset
                  </button>
                )}
              </div>
            </div>

            <div className="ac-list-filters">
              <div className="ac-list-search">
                <i className="fas fa-search" aria-hidden="true" />
                <input
                  type="text"
                  placeholder="Search by name, #, or category..."
                  value={listSearch}
                  onChange={(e) => setListSearch(e.target.value)}
                />
                {listSearch && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => setListSearch('')}
                  >
                    <i className="fas fa-times" />
                  </button>
                )}
              </div>
              <div className="ac-type-filters">
                {(['all', 'hls', 'dash', 'embed'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    className={`ac-filter-btn${typeFilter === t ? ' active' : ''}`}
                    onClick={() => setTypeFilter(t)}
                  >
                    {t === 'all' ? 'All' : t.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>

            <div className="ac-channel-rows">
              {filteredRows.length === 0 ? (
                <div className="ac-empty-list">No matching channels found.</div>
              ) : (
                filteredRows.map(({ channel, index, channelNumber, types }) => (
                  <div
                    key={`${index}-${channel.name}`}
                    className={`ac-row${editingIndex === index ? ' editing' : ''}`}
                  >
                    <div className="ac-row-num">{channelNumber}</div>
                    <div className="ac-row-thumb">
                      <ChannelThumb
                        channel={channel}
                        fallbackClassName="ac-row-fallback"
                        loading="lazy"
                        width={48}
                        height={48}
                      />
                    </div>
                    <div className="ac-row-info">
                      <div className="ac-row-name">{channel.name}</div>
                      <div className="ac-row-meta">
                        {normalizeCategoriesList(channel.category)[0] || channel.description || 'General'}
                        {' · '}
                        {channel.sources.length} {channel.sources.length === 1 ? 'server' : 'servers'}
                        {types.map((t) => (
                          <span key={t} className={`ac-type-badge ac-type-${t}`}>
                            {t.toUpperCase()}
                          </span>
                        ))}
                        {channel.sources.some((s) => hasSourceDrm(s)) && (
                          <span className="ac-type-badge ac-type-drm">DRM</span>
                        )}
                        {hasCustomHeaders(channel) && (
                          <span className="ac-type-badge ac-type-hdr">HDR</span>
                        )}
                        {hasEncryptedSource(channel) && (
                          <span className="ac-type-badge ac-type-enc">ENC</span>
                        )}
                      </div>
                    </div>
                    <div className="ac-row-actions">
                      <button
                        type="button"
                        className="ac-icon-btn"
                        title="Preview stream"
                        aria-label={`Preview ${channel.name}`}
                        onClick={() =>
                          setPreviewState({
                            source: channel.sources[0] || null,
                            channelName: channel.name,
                          })
                        }
                      >
                        <i className="fas fa-play" />
                      </button>
                      <button
                        type="button"
                        className="ac-icon-btn"
                        title="Watch in player"
                        aria-label={`Watch ${channel.name}`}
                        onClick={() => onPlayChannelInPlayer(channel)}
                      >
                        <i className="fas fa-external-link-alt" />
                      </button>
                      <button
                        type="button"
                        className="ac-icon-btn"
                        title="Edit channel"
                        aria-label={`Edit ${channel.name}`}
                        onClick={() => handleEdit(index)}
                      >
                        <i className="fas fa-pen" />
                      </button>
                      <button
                        type="button"
                        className="ac-icon-btn"
                        title="Move up"
                        aria-label={`Move ${channel.name} up`}
                        disabled={index === 0}
                        onClick={() => handleMove(index, -1)}
                      >
                        <i className="fas fa-arrow-up" />
                      </button>
                      <button
                        type="button"
                        className="ac-icon-btn"
                        title="Move down"
                        aria-label={`Move ${channel.name} down`}
                        disabled={index === channels.length - 1}
                        onClick={() => handleMove(index, 1)}
                      >
                        <i className="fas fa-arrow-down" />
                      </button>
                      {confirmDeleteIdx === index ? (
                        <button
                          type="button"
                          className="ac-btn ac-btn-danger ac-btn-xs"
                          onClick={() => handleDelete(index)}
                        >
                          Delete
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="ac-icon-btn ac-icon-danger"
                          title="Delete channel"
                          aria-label={`Delete ${channel.name}`}
                          onClick={() => setConfirmDeleteIdx(index)}
                        >
                          <i className="fas fa-trash" />
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
