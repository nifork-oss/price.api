/* Геометрия 3D-плана без зависимости от Three.js — общая для браузера и тестов. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.Calc3DGeometry = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  function measureValue(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
    const source = String(value == null ? '' : value).trim().replace(/\s+/g, '').replace(/,/g, '.');
    if (!source) return NaN;
    let pos = 0;
    function expression() {
      let value = term();
      while (source[pos] === '+' || source[pos] === '-') {
        const op = source[pos++];
        const rhs = term();
        value = op === '+' ? value + rhs : value - rhs;
      }
      return value;
    }
    function term() {
      let value = factor();
      while (source[pos] === '*' || source[pos] === '/') {
        const op = source[pos++];
        const rhs = factor();
        value = op === '*' ? value * rhs : value / rhs;
      }
      return value;
    }
    function factor() {
      if (source[pos] === '+' || source[pos] === '-') {
        const sign = source[pos++] === '-' ? -1 : 1;
        return sign * factor();
      }
      if (source[pos] === '(') {
        pos++;
        const value = expression();
        if (source[pos++] !== ')') throw new Error('Скобки в размере не закрыты');
        return value;
      }
      const match = source.slice(pos).match(/^(?:\d+(?:\.\d*)?|\.\d+)/);
      if (!match) throw new Error('Некорректный размер: ' + value);
      pos += match[0].length;
      return Number(match[0]);
    }
    try {
      const result = expression();
      if (pos !== source.length || !Number.isFinite(result)) return NaN;
      return result;
    } catch (_) { return NaN; }
  }

  function worldPoint(point) { return [point[0], -point[1]]; }

  function wallHeight(measure, index) {
    return measureValue((measure.wallHeights || [])[index]) || measureValue(measure.height) || 2.7;
  }

  function openingSegments(opening, index, length, wallH) {
    if (Number(opening.wall) !== index) return [];
    const isBalcony = opening.type === 'balcony';
    const windowW = measureValue(opening.w);
    const doorW = isBalcony ? measureValue(opening.dw) : 0;
    const total = windowW + doorW;
    if (!(windowW > 0) || (isBalcony && !(doorW > 0)) || !(total > 0)) return [];
    const rawOffset = measureValue(opening.off);
    let start = Number.isFinite(rawOffset) ? rawOffset : (length - total) / 2;
    if (Number.isFinite(rawOffset) && opening.from === 'end') start = length - rawOffset - total;
    start = Math.max(0, Math.min(length, start));
    const end = Math.min(length, start + total);
    if (end - start < 0.03) return [];
    const clampTop = value => Math.max(0.05, Math.min(wallH, value));
    if (!isBalcony) {
      const h = measureValue(opening.h) || (opening.type === 'door' ? 2.05 : 1.4);
      const sill = opening.type === 'window' ? (Number.isFinite(measureValue(opening.sill)) ? measureValue(opening.sill) : 0.9) : 0;
      return [{ start, end, bottom: Math.max(0, sill), top: clampTop(sill + h), type: opening.type || 'door' }];
    }
    const dh = measureValue(opening.dh) || 2.1;
    const sillValue = measureValue(opening.sill);
    const sill = Number.isFinite(sillValue) ? Math.max(0, sillValue) : 0.9;
    const winBottom = Math.min(sill, dh - 0.05);
    const winTop = clampTop(dh);
    const door = { start: 0, end: 0, bottom: 0, top: clampTop(dh), type: 'door' };
    const win = { start: 0, end: 0, bottom: winBottom, top: winTop, type: 'window' };
    if (opening.side === 'end') {
      win.start = start; win.end = Math.min(end, start + windowW);
      door.start = win.end; door.end = end;
    } else {
      door.start = start; door.end = Math.min(end, start + doorW);
      win.start = door.end; win.end = end;
    }
    return [door, win].filter(part => part.end - part.start > 0.03 && part.top > part.bottom);
  }

  return { measureValue, worldPoint, wallHeight, openingSegments };
});
