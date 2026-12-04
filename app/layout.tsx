import './globals.css';
export const metadata={
  title:'BeagleHood | Dog goods & everyday stories',
  description:'Shop dog essentials, discover the Grapes & Lucy collection and read the Dog Journal.',
  icons:{
    icon:[{url:'/favicon.svg',type:'image/svg+xml'}],
    shortcut:'/favicon.svg',
    apple:'/favicon.svg',
  },
};
export default function Layout({children}:{children:React.ReactNode}){return <html lang="en"><body>{children}</body></html>}
