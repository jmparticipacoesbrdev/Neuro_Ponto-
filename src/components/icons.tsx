import type { SVGProps } from 'react';

// Ícones de linha (24×24, traço arredondado) desenhados para o Neuro Ponto. Sem dependência externa.
type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function Svg({ size = 20, children, ...rest }: IconProps & { children: React.ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

export const IconHome = (p: IconProps) => (
  <Svg {...p}><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5" /><path d="M10 21v-6h4v6" /></Svg>
);
export const IconClock = (p: IconProps) => (
  <Svg {...p}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></Svg>
);
export const IconCalendar = (p: IconProps) => (
  <Svg {...p}><rect x="3" y="5" width="18" height="16" rx="2.5" /><path d="M16 3v4M8 3v4M3 10h18" /></Svg>
);
export const IconCalendarDays = (p: IconProps) => (
  <Svg {...p}><rect x="3" y="5" width="18" height="16" rx="2.5" /><path d="M16 3v4M8 3v4M3 10h18M8 14h.01M12 14h.01M16 14h.01M8 17.5h.01M12 17.5h.01" /></Svg>
);
export const IconLayers = (p: IconProps) => (
  <Svg {...p}><path d="m12 3 9 5-9 5-9-5 9-5Z" /><path d="m3 12.5 9 5 9-5" /><path d="m3 16.5 9 5 9-5" /></Svg>
);
export const IconFileText = (p: IconProps) => (
  <Svg {...p}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" /><path d="M14 3v5h5M9 13h6M9 17h6" /></Svg>
);
export const IconFolder = (p: IconProps) => (
  <Svg {...p}><path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" /></Svg>
);
export const IconUser = (p: IconProps) => (
  <Svg {...p}><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></Svg>
);
export const IconPalm = (p: IconProps) => (
  <Svg {...p}><path d="M12 21v-9" /><path d="M12 12C10 7 6 6 3 7.5c2.5.3 5 1.8 6 4.5" /><path d="M12 12c2-5 6-6 9-4.5-2.5.3-5 1.8-6 4.5" /><path d="M12 12c-1-3.5-.5-6.5 2-9 .5 3.5 0 6.5-2 9Z" /><path d="M7 21h10" /></Svg>
);
export const IconPlane = (p: IconProps) => (
  <Svg {...p}><path d="M17.8 19.2 16 11l3.5-3.5A2.1 2.1 0 0 0 16.5 4.5L13 8 4.8 6.2l-1.6 1.6L10 11.5 7 14.5H4.5l-1.5 1.5 3.5 1.5 1.5 3.5 1.5-1.5V17l3-3 3.7 6.8Z" /></Svg>
);
export const IconBell = (p: IconProps) => (
  <Svg {...p}><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></Svg>
);
export const IconMapPin = (p: IconProps) => (
  <Svg {...p}><path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0Z" /><circle cx="12" cy="10" r="3" /></Svg>
);
export const IconWifi = (p: IconProps) => (
  <Svg {...p}><path d="M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M2 9a15 15 0 0 1 20 0M12 19.5h.01" /></Svg>
);
export const IconQr = (p: IconProps) => (
  <Svg {...p}><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><path d="M14 14h3v3M21 14v.01M17 21h4v-4M14 21v-3" /></Svg>
);
export const IconBriefcase = (p: IconProps) => (
  <Svg {...p}><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 13h18" /></Svg>
);
export const IconList = (p: IconProps) => (
  <Svg {...p}><path d="M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01" /></Svg>
);
export const IconCheck = (p: IconProps) => (
  <Svg {...p}><path d="M20 6 9 17l-5-5" /></Svg>
);
export const IconCheckCircle = (p: IconProps) => (
  <Svg {...p}><circle cx="12" cy="12" r="9" /><path d="m8.5 12 2.5 2.5 4.5-5" /></Svg>
);
export const IconTimer = (p: IconProps) => (
  <Svg {...p}><circle cx="12" cy="13.5" r="7.5" /><path d="M12 10v3.5l2 2M10 2.5h4M18.5 6.5l1.5-1.5" /></Svg>
);
export const IconScale = (p: IconProps) => (
  <Svg {...p}><path d="M12 3v18M8 21h8M5 7h14M12 3l-1 1M12 3l1 1" /><path d="m5 7-3 6.5a3 3 0 0 0 6 0Z" /><path d="m19 7-3 6.5a3 3 0 0 0 6 0Z" /></Svg>
);
export const IconZap = (p: IconProps) => (
  <Svg {...p}><path d="M13 2 4 14h8l-1 8 9-12h-8l1-8Z" /></Svg>
);
export const IconDownload = (p: IconProps) => (
  <Svg {...p}><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="m7 10 5 5 5-5M12 15V3" /></Svg>
);
export const IconPencil = (p: IconProps) => (
  <Svg {...p}><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></Svg>
);
export const IconInfo = (p: IconProps) => (
  <Svg {...p}><circle cx="12" cy="12" r="9" /><path d="M12 16v-4.5M12 8h.01" /></Svg>
);
export const IconAlert = (p: IconProps) => (
  <Svg {...p}><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" /><path d="M12 9v4M12 17h.01" /></Svg>
);
export const IconChevronDown = (p: IconProps) => (
  <Svg {...p}><path d="m6 9 6 6 6-6" /></Svg>
);
export const IconChevronLeft = (p: IconProps) => (
  <Svg {...p}><path d="m15 18-6-6 6-6" /></Svg>
);
export const IconChevronRight = (p: IconProps) => (
  <Svg {...p}><path d="m9 18 6-6-6-6" /></Svg>
);
export const IconArrowRight = (p: IconProps) => (
  <Svg {...p}><path d="M5 12h14M13 6l6 6-6 6" /></Svg>
);
export const IconSwap = (p: IconProps) => (
  <Svg {...p}><path d="M8 3 4 7l4 4M4 7h16M16 21l4-4-4-4M20 17H4" /></Svg>
);
export const IconPlus = (p: IconProps) => (
  <Svg {...p}><path d="M12 5v14M5 12h14" /></Svg>
);
export const IconMenu = (p: IconProps) => (
  <Svg {...p}><path d="M4 6h16M4 12h16M4 18h16" /></Svg>
);
export const IconLogOut = (p: IconProps) => (
  <Svg {...p}><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" /></Svg>
);
export const IconHeadset = (p: IconProps) => (
  <Svg {...p}><path d="M3 14v-2a9 9 0 0 1 18 0v2" /><path d="M21 15a2 2 0 0 1-2 2h-1.5v-6H19a2 2 0 0 1 2 2ZM3 15a2 2 0 0 0 2 2h1.5v-6H5a2 2 0 0 0-2 2Z" /><path d="M19 17v1a3 3 0 0 1-3 3h-3" /></Svg>
);
export const IconUsers = (p: IconProps) => (
  <Svg {...p}><circle cx="9" cy="8" r="4" /><path d="M2 21a7 7 0 0 1 14 0M16 3.2a4 4 0 0 1 0 7.6M22 21a7 7 0 0 0-4.5-6.5" /></Svg>
);
export const IconChart = (p: IconProps) => (
  <Svg {...p}><path d="M3 3v18h18" /><path d="M7.5 16v-4M12 16V8M16.5 16V5" /></Svg>
);
export const IconCheckSquare = (p: IconProps) => (
  <Svg {...p}><rect x="3" y="3" width="18" height="18" rx="3" /><path d="m8.5 12 2.5 2.5 4.5-5" /></Svg>
);
export const IconMegaphone = (p: IconProps) => (
  <Svg {...p}><path d="M3 10.5v3a1 1 0 0 0 1 1h3l6 4.5V5L7 9.5H4a1 1 0 0 0-1 1Z" /><path d="M17 9a4 4 0 0 1 0 6M7 14.5 8.5 20h2.5" /></Svg>
);
export const IconLock = (p: IconProps) => (
  <Svg {...p}><rect x="4" y="10" width="16" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></Svg>
);
export const IconReceipt = (p: IconProps) => (
  <Svg {...p}><path d="M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2Z" /><path d="M9 8h6M9 12h6" /></Svg>
);
export const IconTablet = (p: IconProps) => (
  <Svg {...p}><rect x="5" y="2.5" width="14" height="19" rx="2.5" /><path d="M11 18h2" /></Svg>
);
export const IconBuilding = (p: IconProps) => (
  <Svg {...p}><rect x="4" y="3" width="16" height="18" rx="1.5" /><path d="M9 21v-4h6v4M8.5 7h.01M12 7h.01M15.5 7h.01M8.5 11h.01M12 11h.01M15.5 11h.01" /></Svg>
);
export const IconShield = (p: IconProps) => (
  <Svg {...p}><path d="M12 3 4.5 6v6c0 4.6 3.2 7.9 7.5 9 4.3-1.1 7.5-4.4 7.5-9V6Z" /><path d="m9 12 2 2 4-4" /></Svg>
);
export const IconSliders = (p: IconProps) => (
  <Svg {...p}><path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1.5 14h5M9.5 8h5M17.5 16h5" /></Svg>
);
export const IconPrinter = (p: IconProps) => (
  <Svg {...p}><path d="M6 9V3h12v6" /><rect x="3" y="9" width="18" height="8" rx="2" /><path d="M6 14h12v7H6Z" /></Svg>
);

export const IconFingerprint = (p: IconProps) => (
  <Svg {...p}><path d="M4.5 9.5a8 8 0 0 1 14.6-1.6M20.3 12c.1 2-.1 4-.6 6" /><path d="M7 19.5c.8-2 1.2-4 1.2-7a3.8 3.8 0 0 1 7.6 0c0 3.2-.4 5.9-1.3 8.5" /><path d="M12 12.5c0 3.5-.5 6.3-1.6 9M4 16c.5-1.3.7-2.5.7-4M10 5.4a7 7 0 0 1 2-.3c2.5 0 4.7 1.2 5.9 3.2" /></Svg>
);
export const IconGrid = (p: IconProps) => (
  <Svg {...p}><rect x="3.5" y="3.5" width="6.5" height="6.5" rx="2.2" /><rect x="14" y="3.5" width="6.5" height="6.5" rx="2.2" /><rect x="3.5" y="14" width="6.5" height="6.5" rx="2.2" /><rect x="14" y="14" width="6.5" height="6.5" rx="2.2" /></Svg>
);
export const IconArrowLeft = (p: IconProps) => (
  <Svg {...p}><path d="M19 12H5M11 6l-6 6 6 6" /></Svg>
);
export const IconEnter = (p: IconProps) => (
  <Svg {...p}><path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M4 12h11M11 8l4 4-4 4" /></Svg>
);
export const IconCoffee = (p: IconProps) => (
  <Svg {...p}><path d="M5 9h11v6a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4ZM16 10h1.5a2.5 2.5 0 0 1 0 5H16M9 3v2.5M12.5 3v2.5" /></Svg>
);
export const IconEye = (p: IconProps) => (
  <Svg {...p}><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="2.8" /></Svg>
);
export const IconDatabase = (p: IconProps) => (
  <Svg {...p}><ellipse cx="12" cy="6" rx="8" ry="3" /><path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 10c0 1.7 3.6 3 8 3s8-1.3 8-3M4 14c0 1.7 3.6 3 8 3s8-1.3 8-3" /></Svg>
);
export const IconClipboardCheck = (p: IconProps) => (
  <Svg {...p}><rect x="4.5" y="4" width="15" height="17.5" rx="2.5" /><path d="M9 6.5h6V4a1.5 1.5 0 0 0-1.5-1.5h-3A1.5 1.5 0 0 0 9 4ZM9 14l2.2 2.2 3.8-4.4" /></Svg>
);
export const IconCalendarUmbrella = (p: IconProps) => (
  <Svg {...p}><path d="M10 20H5a2.5 2.5 0 0 1-2.5-2.5v-10A2.5 2.5 0 0 1 5 5h11a2.5 2.5 0 0 1 2.5 2.5V9M14.5 3v4M6.5 3v4M2.5 10h9" /><path d="M11.5 17.2a5.2 5.2 0 0 1 10-2.7ZM16.5 15.9l1.5 4.6a1.3 1.3 0 0 1-2.5.8" /></Svg>
);
export const IconSiren = (p: IconProps) => (
  <Svg {...p}><path d="M7 20v-6a5 5 0 0 1 10 0v6M5 20.5h14M12 3v2.5M5.2 5.7l1.7 1.7M18.8 5.7l-1.7 1.7M2 12.5h2M20 12.5h2" /></Svg>
);
export const IconPresentation = (p: IconProps) => (
  <Svg {...p}><path d="M2.5 4h19M4 4v11a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 15V4M12 2.5V4M8.5 16.5 6.5 21M15.5 16.5l2 4.5M8.5 13v-2M12 13V9.5M15.5 13V7.5" /></Svg>
);
export const IconVolume = (p: IconProps) => (
  <Svg {...p}><path d="M11.5 5 7 9H4a1 1 0 0 0-1 1v4a1 1 0 0 0 1 1h3l4.5 4ZM15 9.5a3.5 3.5 0 0 1 0 5M18 7a7 7 0 0 1 0 10" /></Svg>
);
export const IconEyeOff = (p: IconProps) => (
  <Svg {...p}><path d="M10 5.7a9.3 9.3 0 0 1 2-.2c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.7 3.5M6.5 7.2A16.5 16.5 0 0 0 2.5 12S6 18.5 12 18.5a9 9 0 0 0 5-1.5M10 10a2.8 2.8 0 0 0 4 4M3.5 3.5l17 17" /></Svg>
);
export const IconMail = (p: IconProps) => (
  <Svg {...p}><rect x="3" y="5" width="18" height="14" rx="2.5" /><path d="m3.5 7 8.5 6 8.5-6" /></Svg>
);
export const IconMailCheck = (p: IconProps) => (
  <Svg {...p}><path d="M12 17.5H4.5A2 2 0 0 1 2.5 15.5v-9a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v4M3 6l8 5.7L19 6" /><circle cx="18" cy="17" r="4.5" fill="currentColor" /><path d="m16.2 17 1.3 1.3 2.3-2.5" stroke="#fff" strokeWidth={1.3} /></Svg>
);

export const IconPadlock = (p: IconProps) => (
  <Svg {...p}><rect x="3" y="9.5" width="18" height="12.5" rx="3" /><path d="M6.5 9.5V7a5.5 5.5 0 0 1 11 0v2.5M12 15.5v2.3" /><circle cx="12" cy="14.8" r="1.3" fill="currentColor" /></Svg>
);

/** Marca do Neuro Ponto (cérebro estilizado). */
export const IconBrandBrain = (p: IconProps) => (
  <Svg strokeWidth={1.9} {...p}>
    <path d="M12 4.5A3 3 0 0 0 6.5 5.6 3 3 0 0 0 4 9.4a3.2 3.2 0 0 0 .6 5.4A3 3 0 0 0 7.5 19a3 3 0 0 0 4.5 1.3Z" />
    <path d="M12 4.5a3 3 0 0 1 5.5 1.1A3 3 0 0 1 20 9.4a3.2 3.2 0 0 1-.6 5.4 3 3 0 0 1-2.9 4.2 3 3 0 0 1-4.5 1.3Z" />
    <path d="M12 4.5v15.8M8.5 9.5a2.5 2.5 0 0 1 3.5 0M15.5 9.5a2.5 2.5 0 0 0-3.5 0M8 14.5a2.5 2.5 0 0 0 4 0M16 14.5a2.5 2.5 0 0 1-4 0" />
  </Svg>
);
