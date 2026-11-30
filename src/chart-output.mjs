import { createRequire } from 'node:module';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';

const font = 'Axis Chart';
const require = createRequire(import.meta.url);
const width = 1200;
const height = 720;
let fontsReady = false;

function chartInput(content) {
  const guidance = 'For PNG provide chart JSON with type bar or line, a title, and 1 to 16 matching labels and finite numeric values.';
  let chart;
  try { chart = JSON.parse(content); } catch { throw new Error(guidance); }
  const { type, title, labels, values } = chart ?? {};
  if (!['bar', 'line'].includes(type) || typeof title !== 'string' || !title.trim() || title.length > 120 ||
      !Array.isArray(labels) || !labels.length || labels.length > 16 ||
      !labels.every(label => typeof label === 'string' && label.trim() && label.length <= 80) ||
      !Array.isArray(values) || values.length !== labels.length ||
      !values.every(value => Number.isFinite(value) && Math.abs(value) <= 1e12)) {
    throw new Error(guidance);
  }
  return { type, title: title.trim(), labels, values };
}

function fitText(context, text, available) {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (context.measureText(clean).width <= available) return clean;
  const characters = [...clean];
  while (characters.length && context.measureText(characters.join('') + '…').width > available) characters.pop();
  return characters.join('') + '…';
}

export async function renderChart(content) {
  const { type, title, labels, values } = chartInput(content);
  if (!fontsReady) {
    for (const style of ['', '-Bold']) {
      GlobalFonts.registerFromPath(require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans' + style + '.ttf'), font);
    }
    fontsReady = true;
  }
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  const left = 125;
  const right = width - 55;
  const top = 152;
  const bottom = height - 99;
  const lower = Math.min(0, ...values);
  const upper = Math.max(0, ...values);
  const span = upper - lower || 1;
  const step = (right - left) / labels.length;
  const x = index => left + (index + .5) * step;
  const y = value => bottom - (value - lower) / span * (bottom - top);
  const number = new Intl.NumberFormat('en', { notation: 'compact', maximumSignificantDigits: 3 });

  context.fillStyle = '#f5f2ff';
  context.fillRect(0, 0, width, height);
  context.fillStyle = '#fff';
  context.beginPath();
  context.roundRect(32, 30, width - 64, height - 60, 28);
  context.fill();
  context.fillStyle = '#211b42';
  context.font = `bold 43px "${font}"`;
  context.fillText(fitText(context, title, width - 130), 66, 103);

  context.font = `20px "${font}"`;
  context.textBaseline = 'middle';
  context.textAlign = 'right';
  for (let tick = 0; tick <= 4; tick++) {
    const fraction = tick / 4;
    const row = bottom - fraction * (bottom - top);
    const value = lower + span * fraction;
    context.fillStyle = '#e8e3f3';
    context.fillRect(left, row, right - left, 1);
    context.fillStyle = '#4e466a';
    context.fillText(number.format(value), left - 15, row);
  }
  context.fillStyle = '#8c82a9';
  context.fillRect(left, y(0), right - left, 2);

  if (type === 'bar') {
    const barWidth = Math.min(116, step * .63);
    for (const [index, value] of values.entries()) {
      const plotY = y(value);
      context.fillStyle = value < 0 ? '#9561b1' : '#6350bc';
      context.beginPath();
      context.roundRect(x(index) - barWidth / 2, Math.min(plotY, y(0)),
        barWidth, Math.max(2, Math.abs(plotY - y(0))), 6);
      context.fill();
    }
  } else {
    context.strokeStyle = '#6350bc';
    context.lineWidth = 5;
    context.lineJoin = 'round';
    context.beginPath();
    context.moveTo(x(0), y(values[0]));
    for (let index = 1; index < values.length; index++) context.lineTo(x(index), y(values[index]));
    context.stroke();
    context.fillStyle = '#6350bc';
    for (const [index, value] of values.entries()) {
      context.beginPath();
      context.arc(x(index), y(value), 7, 0, Math.PI * 2);
      context.fill();
    }
  }

  context.fillStyle = '#4e466a';
  context.textAlign = 'center';
  for (const [index, label] of labels.entries()) {
    context.fillText(fitText(context, label, step - 9), x(index), bottom + 30);
  }
  return { bytes: await canvas.encode('png'), preview: { kind: 'image', text: title } };
}
