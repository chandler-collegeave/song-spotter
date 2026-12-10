// Song Spotter VM helper: launcher applet.
// This tiny app never changes, so macOS keeps its Accessibility permission across updates.
// It loads the real helper from ~/SongSpotterHelper/helper.js each time it starts.
ObjC.import('Foundation');
var __path = $.NSHomeDirectory().js + '/SongSpotterHelper/helper.js';
var __s = $.NSString.stringWithContentsOfFileEncodingError(__path, $.NSUTF8StringEncoding, null);
var __loadError = '';
try { (0, eval)(__s.js); } catch (e) { __loadError = String(e); }

function run() {
  if (__loadError || typeof helperRun !== 'function') {
    var a = Application.currentApplication(); a.includeStandardAdditions = true;
    a.displayDialog('Song Spotter helper could not load helper.js: ' + (__loadError || 'missing') + '\nRun the installer again.');
    return;
  }
  return helperRun();
}
function idle() { return typeof helperIdle === 'function' ? helperIdle() : 30; }
function quit() { if (typeof helperQuit === 'function') helperQuit(); return true; }
