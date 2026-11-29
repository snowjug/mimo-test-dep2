import React from 'react';
import { createRoot } from 'react-dom/client';
import { TgApp } from './TgApp';
import './tg.css';

createRoot(document.getElementById('tg-root')!).render(
  <React.StrictMode>
    <TgApp />
  </React.StrictMode>,
);
