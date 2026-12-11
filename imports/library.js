// Browser Files stay in the browser. Dart receives small handles and metadata.
(() => {
  'use strict';
  const base = new URL('.', document.currentScript.src);
  const files = new Map();
  const probes = new Map();
  const aborts = new Map();
  const urls = new Map();
  const voiceBlobs = new Map();
  const prepared = new Map();
  // The catalog's packaged recordings have revision 1.
  const studyCache = 'listenloop-study-v1-' + new URL('../', base).pathname;
  let nextFile = 0;

  function database(name = 'listenloop-flutter-library', stores = ['lessons', 'media', 'voices']) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => {
        for (const store of stores) request.result.createObjectStore(store);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function transaction(stores, mode, perform, job) {
    const controller = new AbortController();
    if (job) aborts.set(job, controller);
    let db;
    try {
      db = await database();
      controller.signal.throwIfAborted();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(stores, mode);
        let request;
        tx.oncomplete = () => resolve(request?.result);
        tx.onabort = () => reject(tx.error || new DOMException('Canceled', 'AbortError'));
        controller.signal.onabort = () => {
          try { tx.abort(); } catch { /* already committed */ }
        };
        try { request = perform(tx); }
        catch (error) { tx.abort(); reject(error); }
      });
    } finally {
      if (job) aborts.delete(job);
      db?.close();
    }
  }

  function selected(handle) {
    const file = files.get(handle);
    if (!file) throw new Error('Choose the file again.');
    return file;
  }

  async function uri(store, key) {
    const id = store + '/' + key;
    if (urls.has(id)) return urls.get(id);
    const blob = await transaction([store], 'readonly', tx => tx.objectStore(store).get(key));
    if (!blob) return null;
    if (!urls.has(id)) {
      urls.set(id, URL.createObjectURL(blob));
      if (store === 'voices') voiceBlobs.set(urls.get(id), blob);
    }
    return urls.get(id);
  }

  globalThis.ListenLoopLibrary = {
    async updateDailyPractice(legacy, transform) {
      const db = await database('listenloop-flutter-practice', ['practice']);
      try {
        await new Promise((resolve, reject) => {
          const tx = db.transaction('practice', 'readwrite');
          const store = tx.objectStore('practice');
          tx.oncomplete = resolve;
          tx.onabort = () => reject(tx.error || new Error('Practice update aborted'));
          const read = store.get('daily');
          read.onsuccess = () => {
            try {
              const next = transform(read.result ?? legacy ?? null);
              if (next != null) store.put(next, 'daily');
            } catch (error) {
              tx.abort();
              reject(error);
            }
          };
        });
      } finally {
        db.close();
      }
    },
    preparedStudyAsset(path) {
      if (!/^assets\/catalog\/(?:voice|teacher)\/[a-z0-9-]+\.mp3$/.test(path)) return Promise.resolve(null);
      const url = new URL('../assets/' + path, base).href;
      if (urls.has(url)) return Promise.resolve(urls.get(url));
      if (prepared.has(url)) return prepared.get(url);
      const opening = (async () => {
        let cache;
        try { cache = await caches.open(studyCache); } catch { /* storage is optional online */ }
        const saved = await cache?.match(url).catch(() => null);
        const response = saved || await fetch(url);
        if (response.status !== 200) return null;
        const audio = await response.blob();
        const head = new Uint8Array(await audio.slice(0, 3).arrayBuffer());
        const mp3 = (head[0] === 73 && head[1] === 68 && head[2] === 51) ||
          (head[0] === 255 && (head[1] & 224) === 224);
        if (!mp3) return null;
        if (cache && !saved) {
          try { await cache.put(url, new Response(audio, {headers: {'Content-Type': 'audio/mpeg'}})); }
          catch { /* The fetched recording can still play when storage is full. */ }
        }
        const source = URL.createObjectURL(audio.slice(0, audio.size, 'audio/mpeg'));
        urls.set(url, source);
        return source;
      })().catch(() => null).finally(() => prepared.delete(url));
      prepared.set(url, opening);
      return opening;
    },
    async list() {
      const lessons = await transaction(['lessons'], 'readonly', tx => tx.objectStore('lessons').getAll());
      return lessons.sort((a, b) => b.created - a.created).map(item => item.data);
    },
    save(id, data, handle, job) {
      return transaction(['lessons', 'media'], 'readwrite', tx => {
        tx.objectStore('media').add(selected(handle), id);
        return tx.objectStore('lessons').add({created: Date.now(), data}, id);
      }, job);
    },
    cancel(job) { aborts.get(job)?.abort(); },
    uri,
    async saveVoice(key, bytes) {
      const blob = new Blob([bytes], {type: 'audio/wav'});
      await transaction(['voices'], 'readwrite', tx => tx.objectStore('voices').put(blob, key));
      const id = 'voices/' + key;
      if (!urls.has(id)) {
        urls.set(id, URL.createObjectURL(blob));
        voiceBlobs.set(urls.get(id), blob);
      }
      return urls.get(id);
    },
    async waveHeader(uri) {
      const blob = voiceBlobs.get(uri);
      return blob ? new Uint8Array(await blob.slice(0, 4096).arrayBuffer()) : null;
    },
  };

  function hasAudio(element) {
    if (element.audioTracks) return element.audioTracks.length > 0;
    if (typeof element.mozHasAudio === 'boolean') return element.mozHasAudio;
    if (element.captureStream) {
      try {
        const stream = element.captureStream();
        const result = stream.getAudioTracks().length > 0;
        stream.getTracks().forEach(track => track.stop());
        return result;
      } catch { /* This browser cannot capture local media. */ }
    }
    return true;
  }

  async function playbackTiming(file, signal) {
    const url = URL.createObjectURL(file);
    const element = new Audio();
    let abort;
    try {
      return await new Promise((resolve, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, {once: true});
        let initial = 0;
        const invalid = () => reject(new Error('This recording cannot play in this browser. Try a different audio or video file.'));
        element.onerror = invalid;
        element.onloadedmetadata = () => { initial = element.duration; };
        element.oncanplay = () => {
          const start = element.currentTime;
          const end = element.duration > initial && initial > 0
            ? Math.max(element.duration, start + initial) : element.duration;
          if (!Number.isFinite(end) || end <= start || !hasAudio(element)) invalid();
          else resolve({start, end});
        };
        element.preload = 'auto';
        element.src = url;
      });
    } finally {
      signal.removeEventListener('abort', abort);
      element.onerror = element.onloadedmetadata = element.oncanplay = null;
      element.removeAttribute('src');
      element.load();
      URL.revokeObjectURL(url);
    }
  }

  function closeProbe(job) {
    const probe = probes.get(job);
    if (probe) {
      probe.controller.abort();
      probe.ffmpeg?.terminate();
      probes.delete(job);
    }
  }

  const textCodecs = new Set('ass eia_608 jacosub microdvd mov_text mpl2 pjs realtext sami stl subrip subviewer subviewer1 text vplayer webvtt'.split(' '));
  globalThis.ListenLoopImport = {
    pick(subtitles) {
      const picker = document.createElement('input');
      picker.type = 'file';
      picker.accept = subtitles ? '.vtt,.srt' : 'audio/*,video/*,.mkv,.mka,.webm';
      return new Promise(resolve => {
        picker.oncancel = () => resolve(null);
        picker.onchange = () => {
          const file = picker.files[0];
          if (!file) return resolve(null);
          const handle = String(++nextFile);
          files.set(handle, file);
          resolve(JSON.stringify({name: file.name, handle}));
        };
        picker.click();
      });
    },
    release(handle) { files.delete(handle); },
    async subtitleBytes(handle) { return new Uint8Array(await selected(handle).arrayBuffer()); },
    async info(handle, embedded, job) {
      const file = selected(handle);
      const probe = {controller: new AbortController()};
      probes.set(job, probe);
      const signal = probe.controller.signal;
      try {
        const {start, end} = await playbackTiming(file, signal);
        if (!embedded) return JSON.stringify({start, end, offset: 0, tracks: []});
        const {FFmpeg, FFFSType} = await import(new URL('ffmpeg/index.js', base).href);
        signal.throwIfAborted();
        const ffmpeg = probe.ffmpeg = new FFmpeg();
        await ffmpeg.load({
          coreURL: new URL('ffmpeg/ffmpeg-core.js', base).href,
          wasmURL: new URL('ffmpeg/ffmpeg-core.wasm', base).href,
        });
        await ffmpeg.createDir('/source');
        if (!await ffmpeg.mount(FFFSType.WORKERFS, {blobs: [{name: 'recording', data: file}]}, '/source')) {
          throw new Error('Could not open the recording.');
        }
        await ffmpeg.ffprobe(['-v', 'error', '-protocol_whitelist', 'file', '-select_streams', 's',
          '-show_entries', 'format=start_time:stream=index,codec_name:stream_tags=language,title,handler_name',
          '-of', 'json', '-o', 'streams.json', '/source/recording']);
        const result = JSON.parse(String(await ffmpeg.readFile('streams.json', 'utf8')));
        const tracks = (result.streams ?? []).filter(stream => textCodecs.has(stream.codec_name))
          .map((stream, i) => ({
            index: stream.index,
            label: stream.tags?.title || stream.tags?.handler_name || ('Track ' + (i + 1)),
            language: stream.tags?.language === 'und' ? '' : stream.tags?.language || '',
          }));
        const containerStart = Number(result.format?.start_time);
        const offset = Number.isFinite(containerStart) ? start - Math.max(0, containerStart) : 0;
        probe.tracks = tracks;
        probe.offset = offset;
        return JSON.stringify({start, end, offset: 0, tracks});
      } catch (error) { closeProbe(job); throw error; }
    },
    async readTrack(index, job) {
      const probe = probes.get(job);
      if (!probe?.tracks.some(track => track.index === index)) throw new Error('Could not find the subtitle track.');
      const ffmpeg = probe.ffmpeg;
      const status = await ffmpeg.exec(['-v', 'error', '-xerror', '-protocol_whitelist', 'file',
        '-copyts', '-itsoffset', probe.offset.toFixed(6), '-i', '/source/recording',
        '-map', '0:' + index, '-c:s', 'webvtt', '-avoid_negative_ts', 'disabled', 'subtitles.vtt']);
      if (status !== 0) throw new Error('Could not extract subtitles. Choose a separate SRT or VTT file.');
      return String(await ffmpeg.readFile('subtitles.vtt', 'utf8'));
    },
    closeProbe,
  };
})();
