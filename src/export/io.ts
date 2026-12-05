import { randomUUID } from 'node:crypto';
import {
  closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync,
  readFileSync, readdirSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { InputError } from '../corpus/validate.js';

function errno(error: unknown, code: string): boolean {
  return typeof error==='object' && error!==null && 'code' in error && error.code===code;
}

export function readText(path: string, maximum: number): string {
  const fd=openSync(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat=fstatSync(fd);
    if (!stat.isFile() || stat.size>maximum) {
      throw new InputError('file','仅接受规定大小内的普通文件');
    }
    const data=readFileSync(fd);
    if (data.length!==stat.size) {
      throw new InputError('file','文件在读取期间改变');
    }
    try {
      return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data);
    } catch {
      throw new InputError('utf8','文件须使用 UTF-8');
    }
  } finally {
    closeSync(fd);
  }
}

export function parse(body: string): unknown {
  try {
    return JSON.parse(body.replace(/^\uFEFF/u,'')) as unknown;
  } catch {
    throw new InputError('parse','输入不是合规的 JSON');
  }
}

export function load(path: string): unknown {
  return parse(readText(path,16*1024*1024));
}

function directory(path: string): void {
  if (!lstatSync(path).isDirectory() || realpathSync(path)!==path) {
    throw new InputError('directory','须使用真实目录');
  }
}

export function exactFiles(path: string, names: string[]): void {
  directory(path);
  const found=readdirSync(path).sort();
  const expected=[...names].sort();
  if (found.length!==expected.length || found.some((name,i)=>name!==expected[i])) {
    throw new InputError('file_set','目录内容与清单不一致');
  }
}

function synchronize(path: string, folder: boolean): void {
  const fd=openSync(path,constants.O_RDONLY | (folder ? constants.O_DIRECTORY : 0));
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function matches(path: string, files: ReadonlyMap<string,string>): boolean {
  try {
    exactFiles(path,[...files.keys()]);
    return [...files].every(([name,body])=>readText(join(path,name),Buffer.byteLength(body))===body);
  } catch (error) {
    if (error instanceof InputError || errno(error,'ENOENT') || errno(error,'ELOOP')) {
      return false;
    }
    throw error;
  }
}

export function publish(path: string, files: ReadonlyMap<string,string>): string {
  const destination=resolve(path);
  const parent=dirname(destination);
  directory(parent);
  if (matches(destination,files)) {
    return destination;
  }
  const stage=join(parent,'.edition-'+randomUUID());
  const guard=destination+'.lock';
  const privateGuard=stage+'.lock';
  mkdirSync(stage,{mode:0o700});
  let held=false;
  let guardCreated=false;
  let published=false;
  try {
    for (const [name,body] of files) {
      const file=join(stage,name);
      writeFileSync(file,body,{flag:'wx',mode:0o600});
      synchronize(file,false);
    }
    synchronize(stage,true);
    writeFileSync(privateGuard,'',{flag:'wx',mode:0o600});
    guardCreated=true;
    try {
      linkSync(privateGuard,guard);
      held=true;
    } catch (error) {
      if (!errno(error,'EEXIST')) {
        throw error;
      }
      if (matches(destination,files)) {
        return destination;
      }
      throw new InputError('busy','交付正在进行，或前次中断留下了锁');
    }
    try {
      lstatSync(destination);
      if (matches(destination,files)) {
        return destination;
      }
      throw new InputError('exists','目标已有不同的交付内容');
    } catch (error) {
      if (!errno(error,'ENOENT')) {
        throw error;
      }
    }
    renameSync(stage,destination);
    published=true;
    synchronize(parent,true);
    return destination;
  } finally {
    if (held) {
      unlinkSync(guard);
    }
    if (guardCreated) {
      unlinkSync(privateGuard);
    }
    if (!published) {
      rmSync(stage,{recursive:true,force:true});
    }
  }
}
