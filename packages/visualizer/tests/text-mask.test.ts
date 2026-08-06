import { afterEach, describe, expect, it } from 'bun:test';
import { buildTextMask } from '../src/widget/text-mask';
import { fillTextCalls, installDom, uninstallDom } from './dom-harness';

afterEach(uninstallDom);

// glyph width model for the fit-loop tests: half the font size per character,
// parsed from the ctx.font string the mask builder sets
const proportional = (text: string, font: string): number => {
  const size = Number.parseFloat(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? '0');
  return size * text.length * 0.5;
};

const fontSizeOf = (font: string): number =>
  Number.parseFloat(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? '0');

describe('buildTextMask placement', () => {
  it('centers the word by default', () => {
    installDom();
    buildTextMask('celilo', 200, 60, 'serif', 500);
    const [call] = fillTextCalls();
    expect(call.align).toBe('center');
    expect(call.x).toBe(100);
  });

  it('left-aligns at insetX when given', () => {
    installDom();
    buildTextMask('celilo', 200, 60, 'serif', 500, 48);
    const [call] = fillTextCalls();
    expect(call.align).toBe('left');
    expect(call.x).toBe(48);
  });

  it('shrinks the word to fitW instead of the board width', () => {
    // roomy board: 6 chars at size 74 measure 222 < the default 0.92*W = 368,
    // so without fitW the size stays at the H*0.74 start
    installDom({ measureTextWidth: proportional });
    buildTextMask('celilo', 400, 100, 'serif', 500, 0);
    const unconstrained = fontSizeOf(fillTextCalls()[0].font);
    expect(unconstrained).toBe(74);
    uninstallDom();

    // same board with fitW 90: the fit loop must shrink until it fits
    installDom({ measureTextWidth: proportional });
    buildTextMask('celilo', 400, 100, 'serif', 500, 0, 90);
    const call = fillTextCalls()[0];
    const fitted = fontSizeOf(call.font);
    expect(fitted).toBeLessThan(unconstrained);
    expect(proportional('celilo', call.font)).toBeLessThanOrEqual(90);
  });

  it('derives the fit width from the inset when fitW is omitted', () => {
    // inset eats most of the board: available (W - insetX) * 0.96 = 76.8,
    // so the word must come out smaller than on the uninset board
    installDom({ measureTextWidth: proportional });
    buildTextMask('celilo', 400, 100, 'serif', 500, 320);
    const call = fillTextCalls()[0];
    expect(call.align).toBe('left');
    expect(proportional('celilo', call.font)).toBeLessThanOrEqual((400 - 320) * 0.96);
  });
});
