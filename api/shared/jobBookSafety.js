// Safety folder in a project's Job Book — kept as the import the send
// functions already use. The rules now live in ./safety.js alongside the rest
// of the safety-record plumbing.
const s = require('./safety');

module.exports = {
  SAFETY_FOLDER: s.SAFETY_FOLDER,
  jhaFileName: s.jhaFileName,
  incidentFileName: s.incidentFileName,
  talkFileName: s.talkFileName,
  safetyPath: s.safetyPath,
  putSafetyCopy: s.putSafetyCopy,
};
