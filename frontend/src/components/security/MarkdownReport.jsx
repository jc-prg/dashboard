import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

// Markdown report of a webhook alert (written by a security-check skill, so untrusted):
// no raw HTML (react-markdown default), no images (they would load external URLs - only the
// alt text is shown), links only to http(s)/mailto/#anchors and in a new tab without referrer.
const SAFE_URL = /^(https?:|mailto:|#)/i

export function safeUrl(url) {
  const u = String(url || '').trim()
  return SAFE_URL.test(u) ? u : ''
}

const components = {
  h1: props => <h1 className="text-base font-semibold text-gray-900 dark:text-white mt-3 mb-1" {...strip(props)} />,
  h2: props => <h2 className="text-sm font-semibold text-gray-900 dark:text-white mt-3 mb-1" {...strip(props)} />,
  h3: props => <h3 className="text-sm font-medium text-gray-800 dark:text-gray-100 mt-2 mb-1" {...strip(props)} />,
  h4: props => <h4 className="text-sm font-medium text-gray-800 dark:text-gray-100 mt-2 mb-1" {...strip(props)} />,
  p: props => <p className="my-1.5" {...strip(props)} />,
  ul: props => <ul className="list-disc pl-5 my-1.5 space-y-0.5" {...strip(props)} />,
  ol: props => <ol className="list-decimal pl-5 my-1.5 space-y-0.5" {...strip(props)} />,
  blockquote: props => <blockquote className="border-l-2 border-gray-300 dark:border-gray-600 pl-3 text-gray-600 dark:text-gray-400 my-2" {...strip(props)} />,
  a: ({ node, href, ...props }) => (
    href ? <a href={href} target="_blank" rel="noopener noreferrer" className="text-blue-600 dark:text-blue-400 underline" {...props} /> : <span {...props} />
  ),
  img: ({ alt }) => <span className="italic text-gray-500">[image{alt ? `: ${alt}` : ''}]</span>,
  table: props => (
    <div className="overflow-x-auto my-2"><table className="text-xs border-collapse" {...strip(props)} /></div>
  ),
  th: props => <th className="border border-gray-200 dark:border-gray-700 px-2 py-1 text-left font-semibold bg-gray-50 dark:bg-gray-800" {...strip(props)} />,
  td: props => <td className="border border-gray-200 dark:border-gray-700 px-2 py-1 align-top" {...strip(props)} />,
  pre: props => <pre className="bg-gray-50 dark:bg-gray-900 rounded p-2 my-2 overflow-x-auto text-xs" {...strip(props)} />,
  code: props => <code className="font-mono text-xs bg-gray-100 dark:bg-gray-800 rounded px-1" {...strip(props)} />,
  hr: () => <hr className="my-3 border-gray-200 dark:border-gray-700" />,
}

// react-markdown passes the syntax tree node as a prop - it must not end up in the DOM
function strip({ node, ...props }) {
  return props
}

export default function MarkdownReport({ text }) {
  return (
    <div className="text-sm text-gray-800 dark:text-gray-200 break-words">
      <Markdown remarkPlugins={[remarkGfm]} components={components} urlTransform={safeUrl}>{text}</Markdown>
    </div>
  )
}
