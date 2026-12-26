import './globals.css'
import type { Metadata } from 'next'
import { Inter } from 'next/font/google'
import { Toaster } from 'react-hot-toast'
import { Providers } from '@/components/Providers'
import { buildSiteMetadata } from '@/lib/seo'

const inter = Inter({ subsets: ['latin'] })

// Site-wide defaults (canonical base, OpenGraph, Twitter, robots) live in
// lib/seo so metadata and JSON-LD read from one set of brand facts.
export const metadata: Metadata = buildSiteMetadata()

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en">
      <body className={inter.className}>
        <Providers>
          {children}
        </Providers>
        <Toaster
          position="top-right"
          toastOptions={{
            // Long enough to read a sentence; an error stays longer still.
            duration: 5000,
            style: {
              background: '#363636',
              color: '#fff',
            },
            success: {
              iconTheme: {
                primary: '#10b981',
                secondary: '#fff',
              },
            },
            error: {
              duration: 9000,
              iconTheme: {
                primary: '#ef4444',
                secondary: '#fff',
              },
            },
          }}
        />
      </body>
    </html>
  )
}





