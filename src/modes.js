const read = new Set([
  'live_routing','live_search_effects','live_check_slot','audio_mixdown','audio_mixdown_versions',
  'audio_detect_key','audio_detect_chords','audio_detect_notes','audio_harmonic_audit','vocal_analyze',
  'studio_guide', 'studio_demo', 'song_list', 'song_read', 'song_diff','song_history',
  'live_status','live_session_check','live_song','live_tracks','live_notes','live_channels','live_inserts',
  'live_sends','live_plugins','live_plugin_params','live_meters','live_list_commands',
  'live_mix_audit', 'audio_capabilities', 'audio_analyze', 'audio_compare_windows',
]);
export function parseMode(raw = 'read') {
  if (!['read', 'review', 'full'].includes(raw)) throw new Error('Use STUDIO_MCP_MODE=read, review or full.');
  return raw;
}
export function access(name) {
  if (name === 'live_mixer_review') return 'review';
  return read.has(name) ? 'read' : 'full';
}
export function allowed(name, mode) {
  if (name === 'live_eval') return false;
  return mode === 'full' || access(name) === 'read' || (access(name) === 'review' && mode === 'review');
}
