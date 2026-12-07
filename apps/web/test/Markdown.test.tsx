import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';

import { Markdown } from '../src/components/Markdown.tsx';

const draw = (ui: React.ReactNode) => render(<MemoryRouter>{ui}</MemoryRouter>).container;
const highlighted = (container: HTMLElement) =>
  [...container.querySelectorAll('mark.kb-quote-hit')].map((mark) => mark.textContent).join('');

describe('Markdown safety', () => {
  it('never turns raw HTML or script URLs into live markup', () => {
    const container = draw(
      <Markdown>
        {'<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[x](javascript:alert(1))'}
      </Markdown>,
    );
    expect(container.querySelector('script, img, [onerror]')).toBeNull();
    expect(container.querySelector('a')?.getAttribute('href') ?? '').not.toContain('javascript');
  });
});

describe('links', () => {
  it('routes app paths inside the app and treats //host as another site', () => {
    const container = draw(<Markdown>{'[a](/articles/kb-001) [b](//evil.example/x)'}</Markdown>);
    const [internal, external] = container.querySelectorAll('a');
    expect(internal!.getAttribute('target')).toBeNull();
    expect(external!.getAttribute('target')).toBe('_blank');
    expect(external!.getAttribute('rel')).toContain('noopener');
  });
});

describe('citation landing', () => {
  const body = '**Limits**\n\n- **Standard:** 250 actions per month\n- **Pro:** 25,000 actions';

  it('highlights the quote, ignoring Markdown symbols and case', () => {
    const container = draw(<Markdown quote="**standard:** 250 actions">{body}</Markdown>);
    expect(highlighted(container)).toBe('Standard: 250 actions');
  });

  it('highlights a quote that spans two list items', () => {
    const quote = '- **Standard:** 250 actions per month\n- **Pro:** 25,000 actions';
    const container = draw(<Markdown quote={quote}>{body}</Markdown>);
    expect(highlighted(container)).toContain('250 actions per month');
    expect(highlighted(container)).toContain('Pro: 25,000 actions');
  });

  it('treats typographic and straight quotes as the same', () => {
    const container = draw(
      <Markdown quote="won’t ‘catch up’">{"They won't 'catch up'."}</Markdown>,
    );
    expect(highlighted(container)).toBe("won't 'catch up'");
  });

  it('finds a quote that kept the prompt escaping of < and >', () => {
    const container = draw(
      <Markdown quote="**Admin** &gt; **Usage**, &lt; 5 seats">
        {'Open **Admin** > **Usage**, < 5 seats only.'}
      </Markdown>,
    );
    expect(highlighted(container).replace(/\s+/g, ' ')).toContain('Usage, < 5 seats');
  });

  it('highlights nothing when the quote is gone', () => {
    const container = draw(<Markdown quote="Standard: 1,500 actions">{body}</Markdown>);
    expect(container.querySelector('mark')).toBeNull();
  });
});

describe('answer citations', () => {
  it('links known markers and leaves unknown ones as text', () => {
    const container = draw(
      <Markdown citations={new Map([[1, '/articles/kb-024']])}>{'Yes [1] and [7].'}</Markdown>,
    );
    expect(container.querySelector('a.kb-cite')?.getAttribute('href')).toBe('/articles/kb-024');
    expect(container.textContent).toContain('[7]');
  });
});
