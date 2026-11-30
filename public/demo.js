for (const recording of document.querySelectorAll('details.demo-recording')) {
  const video = recording.querySelector('video');
  recording.addEventListener('toggle', () => {
    if (!recording.open) video.pause();
  });
}
