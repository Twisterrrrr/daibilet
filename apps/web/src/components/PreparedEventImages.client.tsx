'use client';
import {createContext, useContext, useState, type ReactNode, type CSSProperties} from 'react';
import type {PreparedEventImages} from '@/lib/prepared-event-preview';

const Context=createContext<PreparedEventImages>({});
export function PreparedEventImagesProvider({images,children}:{images:PreparedEventImages;children:ReactNode}) {
  return <Context.Provider value={images}>{children}</Context.Provider>;
}
export function usePreparedEventImage(source:string) {
  const images=useContext(Context);
  return Object.prototype.hasOwnProperty.call(images,source) ? images[source] : undefined;
}
export function PreparedEventImage({small,large,alt,sizes,priority,style,className,fallback}:{
  small:string;large:string;alt?:string;sizes?:string;priority?:boolean;
  style?:CSSProperties;className?:string;fallback:ReactNode;
}) {
  const [failed,setFailed]=useState(false);
  if(failed) return <>{fallback}</>;
  return <img src={small} srcSet={`${small} 320w, ${large} 640w`} sizes={sizes}
    alt={alt || ''} loading={priority?'eager':'lazy'} fetchPriority={priority?'high':undefined}
    className={`absolute inset-0 h-full w-full ${className || ''}`} style={style} onError={()=>setFailed(true)}/>;
}
