import { StrictMode } from 'react';
import { createRoot,type Root } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import { themeStore } from './themes/theme-store';
import { startTabletTouch, tabletMode } from './components/tablet-mode';

// Restaurer les couleurs avant le premier rendu de React.
themeStore.initialize();
tabletMode.initialize();
startTabletTouch();

const container=document.getElementById('root')! as HTMLElement&{runklmrunRoot?:Root};
const root=container.runklmrunRoot??=createRoot(container);
root.render(
  <StrictMode><App /></StrictMode>,
);
