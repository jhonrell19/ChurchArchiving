import type { Metadata } from 'next'
import { Atkinson_Hyperlegible, Source_Serif_4 } from 'next/font/google'
import '@tabler/icons-webfont/dist/tabler-icons.min.css'
import './globals.css'
import ApiWorkspace from '@/components/ApiWorkspace'
import Navbar from './components/Navbar'
import { FeedbackProvider } from '@/components/ui/FeedbackProvider'
import SessionHistoryGuard from '@/components/auth/SessionHistoryGuard'

// Atkinson Hyperlegible: built for low-vision readers, for body text and forms.
// Source Serif 4: headings, in the spirit of the parish registers and certificates.
const sans = Atkinson_Hyperlegible({ subsets: ['latin'], weight: ['400', '700'], variable: '--font-sans', display: 'swap' })
const serif = Source_Serif_4({ subsets: ['latin'], weight: ['600', '700'], variable: '--font-serif', display: 'swap' })

export const metadata: Metadata = {
  title: 'Iglesia Filipina Independiente – Maragondon, Cavite',
  description: 'A heritage of faith, independence, and service since 1902.',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${serif.variable}`} suppressHydrationWarning>
      <body suppressHydrationWarning>
        <FeedbackProvider>
          <SessionHistoryGuard />
          <Navbar />
          <ApiWorkspace>{children}</ApiWorkspace>
        </FeedbackProvider>
      </body>
    </html>
  )
}