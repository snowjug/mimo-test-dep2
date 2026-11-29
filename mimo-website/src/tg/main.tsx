import React from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { TgApp } from './TgApp';
// Same design tokens, Geist font and Lovelo wordmark as printmimo.tech, so the Mini App looks like the website.
import '../styles/index.css';
import './tg.css';

createRoot(document.getElementById('tg-root')!).render(
  <React.StrictMode>
    <MemoryRouter>
      <TgApp />
    </MemoryRouter>
  </React.StrictMode>,
);
