const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage();
  await p.goto('' + (process.env.APP_URL || 'http://localhost:8080') + '/manifest.webmanifest');
  const r = await p.evaluate(async () => {
    const out = {};
    for (const [c, codec] of [['avc','avc1.640028'],['vp9','vp09.00.40.08'],['av1','av01.0.08M.08']]) {
      try { out[c] = (await VideoEncoder.isConfigSupported({codec, width:1280, height:720, bitrate:4e6})).supported; } catch(e){ out[c]='err '+e.message }
      try { out[c+'dec'] = (await VideoDecoder.isConfigSupported({codec, codedWidth:1280, codedHeight:720})).supported; } catch(e){ out[c+'dec']='err' }
    }
    for (const c of ['mp4a.40.2','opus']) { try { out[c] = (await AudioEncoder.isConfigSupported({codec:c, sampleRate:48000, numberOfChannels:2, bitrate:128000})).supported } catch(e) { out[c]='err' } }
    out.vid = document.createElement('video').canPlayType('video/mp4; codecs="avc1.42E01E"');
    return out;
  });
  console.log(r, b.version());
  await b.close();
})();
