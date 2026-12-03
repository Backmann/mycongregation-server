import { MailService } from './mail.service';

/**
 * «Выдан код входа» (3 December 2026): the letter a person gets when an
 * administrator makes a code that signs in to his account. It says until
 * when, says the password did not change, says what to do if he did not ask
 * — and never carries the code itself.
 */
describe('the letter about a sign-in code made by an administrator', () => {
  const build = () => {
    const sent: { subject: string; html: string; text: string }[] = [];
    const service = Object.create(MailService.prototype) as MailService;
    Object.assign(service, {
      logger: { warn: jest.fn(), log: jest.fn(), error: jest.fn() },
      deliver: (_to: string, subject: string, html: string, text: string) => {
        sent.push({ subject, html, text });
        return Promise.resolve(true);
      },
    });
    return { service, sent };
  };

  it.each([
    ['ru', 'до 17:32', 'Выйти там'],
    ['de', 'bis 17:32', 'Dort abmelden'],
    ['en', 'until 17:32', 'Sign out there'],
  ])('%s: the time, the way out, no code', async (lang, until, out) => {
    const { service, sent } = build();
    await service.sendSignInCodeByAdmin('a@b.org', lang, '17:32', {
      recipientName: 'Вера',
      // Even if a caller passes it: this person gets in with the code.
      loginName: 'sidorova.vera',
    });
    expect(sent).toHaveLength(1);
    for (const part of [sent[0].html, sent[0].text]) {
      expect(part).toContain(until);
      expect(part).toContain(out);
      // Nothing that sends him to a name and a password (review, 3 Dec).
      expect(part).not.toContain('sidorova.vera');
      expect(part).not.toMatch(/тем же именем|same name|gleichen Namen/);
      // Not an invitation: nobody «invited» him.
      expect(part).not.toMatch(/пригласил|invited|eingeladen/);
      expect(part).not.toContain('{{time}}');
      expect(part).not.toMatch(/\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/);
    }
  });
});
