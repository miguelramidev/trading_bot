// Prueba `keyToCommand`: qué comando da cada tecla y cuándo no da ninguno (modificadores, campos editables, diálogo abierto, tecla repetida, tecla desconocida).
import { describe, expect, it } from 'vitest';
import { keyToCommand, type ShortcutEvent } from './shortcuts';

const base: ShortcutEvent = { key: '', repeat: false, ctrl: false, meta: false, alt: false, targetIsEditable: false, dialogOpen: false };
const press = (key: string, extra: Partial<ShortcutEvent> = {}) => keyToCommand({ ...base, key, ...extra });

describe('keyToCommand', () => {
  it.each([
    ['ArrowRight', 'step'],
    [' ', 'togglePlay'],
    ['+', 'faster'],
    ['=', 'faster'],
    ['-', 'slower'],
    ['r', 'recenter'],
    ['R', 'recenter'],
    ['?', 'help'],
  ] as const)('la tecla "%s" da %s', (key, command) => {
    expect(press(key)).toBe(command);
  });

  it.each(['ctrl', 'meta', 'alt'] as const)('con %s apretada no da comando', (modifier) => {
    expect(press('ArrowRight', { [modifier]: true })).toBeNull();
    expect(press(' ', { [modifier]: true })).toBeNull();
    expect(press('r', { [modifier]: true })).toBeNull();
  });

  it('en un campo editable no da comando', () => {
    expect(press(' ', { targetIsEditable: true })).toBeNull();
    expect(press('-', { targetIsEditable: true })).toBeNull();
  });

  it('con un diálogo abierto no da comando', () => {
    expect(press('ArrowRight', { dialogOpen: true })).toBeNull();
    expect(press('?', { dialogOpen: true })).toBeNull();
  });

  it('con la tecla mantenida siguen →, + , = y -', () => {
    expect(press('ArrowRight', { repeat: true })).toBe('step');
    expect(press('+', { repeat: true })).toBe('faster');
    expect(press('=', { repeat: true })).toBe('faster');
    expect(press('-', { repeat: true })).toBe('slower');
  });

  it('con la tecla mantenida, Espacio, R y ? no dan comando', () => {
    expect(press(' ', { repeat: true })).toBeNull();
    expect(press('r', { repeat: true })).toBeNull();
    expect(press('R', { repeat: true })).toBeNull();
    expect(press('?', { repeat: true })).toBeNull();
  });

  it('una tecla desconocida no da comando', () => {
    expect(press('a')).toBeNull();
    expect(press('Enter')).toBeNull();
    expect(press('ArrowLeft')).toBeNull();
    expect(press('')).toBeNull();
  });
});
