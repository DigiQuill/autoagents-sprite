for (const recording of document.querySelectorAll('details.demo-recording')) {
  const video = recording.querySelector('video');
  const duration = recording.querySelector('.demo-recording-duration');
  function showDuration() {
    if (!Number.isFinite(video.duration) || video.duration <= 0) return;
    const total = Math.round(video.duration);
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    duration.dateTime = `PT${minutes}M${seconds}S`;
    duration.textContent = `${minutes}:${String(seconds).padStart(2, '0')}`;
    duration.hidden = false;
  }
  video.addEventListener('loadedmetadata', showDuration);
  showDuration();
  recording.addEventListener('toggle', () => {
    if (!recording.open) video.pause();
  });
}
