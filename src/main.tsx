import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { installApiFetchInterceptor } from './lib/apiClient.ts';
import './index.css';

installApiFetchInterceptor();
registerSW({ immediate: true });

createRoot(document.getElementById('root')!).render(<App />);
