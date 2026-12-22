import { memo, useRef, useState, type ComponentProps } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';
import { Check, Copy } from 'lucide-react';
import { setStore } from '../store';

function CodeBlock({ children }: ComponentProps<'pre'>) {
  const ref = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard.writeText(ref.current?.innerText ?? '');
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="code-block">
      <button className="icon" title="Copy" aria-label="Copy code" onClick={copy}>{copied ? <Check size={13} /> : <Copy size={13} />}</button>
      <pre ref={ref}>{children}</pre>
    </div>
  );
}

const components: Components = {
  pre: CodeBlock,
  a: ({ href = '', children }) => (
    <a
      href={href}
      onClick={(event) => {
        event.preventDefault();
        if (/^(https?|mailto):/i.test(href)) void window.boss.openExternal(href);
        else if (href && !href.startsWith('#')) setStore({ panel: 'files', openFile: decodeURIComponent(href).replace(/[:#]L?\d+.*$/, '') });
      }}
    >
      {children}
    </a>
  ),
};

const remark = [remarkGfm];
const rehype = [rehypeHighlight];

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown remarkPlugins={remark} rehypePlugins={rehype} components={components}>{text}</ReactMarkdown>
    </div>
  );
});
