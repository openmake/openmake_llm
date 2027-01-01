/** 폰 화면의 부품을 상태 하나로 그린다 — `?s=<상태>&lang=<ko|en>`. 상태가 없으면 이름의 목록만 낸다. */
import { NextIntlClientProvider } from 'next-intl';
import React, { type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { RemoteViewer } from '../../../apps/web/app/remote/viewer';
import en from '../../../apps/web/messages/en.json';
import ko from '../../../apps/web/messages/ko.json';
import { STATES } from './remote-states';

const query = new URLSearchParams(location.search);
const name = query.get('s');
const lang = query.get('lang') === 'en' ? 'en' : 'ko';
const problems: string[] = [];
Object.assign(window, { stateNames: Object.keys(STATES), problems });

if (name) {
    createRoot(document.getElementById('root')!).render(
        <NextIntlClientProvider locale={lang} messages={{ remote: (lang === 'ko' ? ko : en).remote }} timeZone="Asia/Seoul" onError={(e) => problems.push(e.message)}>
            <div className="omk-remote" lang={lang}><RemoteViewer deps={{} as ComponentProps<typeof RemoteViewer>['deps']} /></div>
        </NextIntlClientProvider>,
    );
    if (name.endsWith('-opened')) setTimeout(() => document.querySelectorAll<HTMLButtonElement>('.row > button').forEach((b) => b.click()), 30);
}
