import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

interface MarkdownMessageProps {
  content: string;
}

function safeHref(href?: string): string | undefined {
  if (!href) return undefined;
  const trimmed = href.trim();
  if (/^(https?:|mailto:|\/)/i.test(trimmed)) return trimmed;
  return undefined;
}

export const MarkdownMessage: React.FC<MarkdownMessageProps> = ({ content }) => {
  return (
    <div className="text-sm leading-relaxed break-words [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children }) => (
            <h1 className="font-display text-lg font-semibold mt-3 mb-1.5">{children}</h1>
          ),
          h2: ({ children }) => (
            <h2 className="font-display text-base font-semibold mt-3 mb-1.5">{children}</h2>
          ),
          h3: ({ children }) => (
            <h3 className="font-display text-sm font-semibold mt-2.5 mb-1">{children}</h3>
          ),
          p: ({ children }) => <p className="mb-2 last:mb-0">{children}</p>,
          strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
          em: ({ children }) => <em className="italic">{children}</em>,
          ul: ({ children }) => <ul className="list-disc pl-5 mb-2 space-y-1">{children}</ul>,
          ol: ({ children }) => <ol className="list-decimal pl-5 mb-2 space-y-1">{children}</ol>,
          li: ({ children }) => <li className="leading-relaxed">{children}</li>,
          blockquote: ({ children }) => (
            <blockquote className="border-l-2 border-[#E98365] pl-3 my-2 opacity-90 italic">
              {children}
            </blockquote>
          ),
          hr: () => <hr className="my-3 border-[#E7DFD3] dark:border-[#332d26]" />,
          a: ({ href, children }) => (
            <a
              href={safeHref(href)}
              target="_blank"
              rel="noreferrer"
              className="underline text-[#C95C3F] dark:text-[#EE9478] hover:opacity-80"
            >
              {children}
            </a>
          ),
          pre: ({ children }) => (
            <pre className="my-2 rounded-xl bg-[#1F1C18] dark:bg-[#13110F] text-[#FAF7F2] p-3 overflow-x-auto text-xs font-code [&_code]:bg-transparent [&_code]:border-0 [&_code]:p-0 [&_code]:rounded-none [&_code]:text-inherit">
              {children}
            </pre>
          ),
          code: ({ className, children, ...props }) => (
            <code
              className={`font-code text-[12px] rounded-md bg-[#F5EFE6] dark:bg-[#2a2520] px-1.5 py-0.5 border border-[#E7DFD3] dark:border-[#38312a] ${className || ''}`}
              {...props}
            >
              {children}
            </code>
          ),
          table: ({ children }) => (
            <div className="my-2 overflow-x-auto">
              <table className="w-full border-collapse text-xs">{children}</table>
            </div>
          ),
          th: ({ children }) => (
            <th className="border border-[#E7DFD3] dark:border-[#332d26] bg-[#F5EFE6] dark:bg-[#2a2520] px-2.5 py-1.5 text-left font-semibold">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="border border-[#E7DFD3] dark:border-[#332d26] px-2.5 py-1.5">
              {children}
            </td>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
};
