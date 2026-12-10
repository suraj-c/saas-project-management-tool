import { parseMentions } from '../../src/comments/comment.service';
import { csvEscape, csvRow, toCsv } from '../../src/reports/csv';
import { renderNotificationEmail } from '../../src/notifications/jobs/send-email-notification.job';
import { slugify } from '../../src/tenants/tenant.service';
import { durationBetween } from '../../src/time-tracking/timer.service';

describe('parseMentions', () => {
  it('extracts unique membership ids from mention tokens', () => {
    const a = '11111111-1111-1111-1111-111111111111';
    const b = '22222222-2222-2222-2222-222222222222';
    const text = `hey @[Ann](mid:${a}) and @[Bob](mid:${b}) and again @[Ann](mid:${a.toUpperCase()})`;
    expect(parseMentions(text)).toEqual([a, b]);
  });
  it('ignores plain @ text', () => {
    expect(parseMentions('email me at a@b.com @nobody')).toEqual([]);
  });
});

describe('csv', () => {
  it('escapes quotes, commas and newlines', () => {
    expect(csvEscape('plain')).toBe('plain');
    expect(csvEscape('a,b')).toBe('"a,b"');
    expect(csvEscape('say "hi"')).toBe('"say ""hi"""');
    expect(csvEscape('line\nbreak')).toBe('"line\nbreak"');
    expect(csvEscape(null)).toBe('');
    expect(csvEscape(new Date('2026-01-02T03:04:05Z'))).toBe('2026-01-02T03:04:05.000Z');
  });
  it('renders rows with CRLF', () => {
    expect(csvRow(['a', 1])).toBe('a,1\r\n');
    expect(toCsv([{ x: 1, y: 'two' }])).toBe('x,y\r\n1,two\r\n');
    expect(toCsv([], ['x'])).toBe('x\r\n');
  });
});

describe('renderNotificationEmail', () => {
  const base = { notificationId: 'n', to: 'a@b.c', recipientName: 'A', webUrl: 'https://app', payload: { taskTitle: 'Ship it', actorName: 'Bob', projectId: 'p', boardId: 'b', taskId: 't' } };
  it('renders assignment', () => {
    const r = renderNotificationEmail({ ...base, eventType: 'task.assigned' });
    expect(r.subject).toBe('You were assigned: Ship it');
    expect(r.text).toContain('https://app/projects/p/boards/b?task=t');
  });
  it('renders mention and comment', () => {
    expect(renderNotificationEmail({ ...base, eventType: 'comment.mentioned' }).subject).toContain('mentioned you');
    expect(renderNotificationEmail({ ...base, eventType: 'comment.created' }).subject).toContain('New comment');
  });
});

describe('slugify', () => {
  it('normalises names', () => {
    expect(slugify('Acme Corp!')).toBe('acme-corp');
    expect(slugify('   ')).toBe('workspace');
  });
});

describe('durationBetween', () => {
  it('rounds to whole seconds and never goes negative', () => {
    expect(durationBetween(new Date(0), new Date(1500))).toBe(2);
    expect(durationBetween(new Date(1000), new Date(0))).toBe(0);
  });
});
