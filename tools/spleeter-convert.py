#!/usr/bin/env python3
"""Đổi mô hình tách giọng Spleeter 2stems (Deezer, MIT) từ ONNX sang models/vocals.bin cho src/content/separator.js.

    python tools/spleeter-convert.py <thư mục có vocals.fp16.onnx và accompaniment.fp16.onnx> models/vocals.bin

Nguồn: https://github.com/k2-fsa/sherpa-onnx/releases/tag/source-separation-models (sherpa-onnx-spleeter-2stems-fp16).
Trọng số nén còn 8 bit theo từng kênh ra. Mỗi lớp: A, B (chuẩn hoá), S, C (tỉ lệ, độ lệch kênh ra) kiểu float32, rồi trọng số.
"""
import sys
import numpy as np
import struct
def fields(b):
    i=0;n=len(b)
    def vi():
        nonlocal i
        r=s=0
        while 1:
            c=b[i];i+=1;r|=(c&127)<<s;s+=7
            if c<128:return r
    while i<n:
        k=vi();f,w=k>>3,k&7
        if w==0:yield f,vi()
        elif w==2:
            l=vi();yield f,b[i:i+l];i+=l
        elif w==5:yield f,struct.unpack('<f',b[i:i+4])[0];i+=4
        elif w==1:i+=8
def ints(v):
    if isinstance(v,int):return [v]
    out=[];i=0
    while i<len(v):
        r=s=0
        while 1:
            c=v[i];i+=1;r|=(c&127)<<s;s+=7
            if c<128:break
        out.append(r if r<2**63 else r-2**64)
    return out
def tensor(b):
    d=[];t=0;name='';raw=b''
    for f,v in fields(b):
        if f==1:d+=ints(v)
        elif f==2:t=v
        elif f==8:name=bytes(v).decode()
        elif f==9:raw=v
    return name,np.frombuffer(raw,{1:np.float32,10:np.float16,7:np.int64,6:np.int32}[t]).reshape(d) if raw else (name,None)[1]
def load(p):
    b=memoryview(open(p,'rb').read());g=[v for f,v in fields(b) if f==7][0]
    nodes=[];init={};io=[]
    for f,v in fields(g):
        if f==1:
            n={'in':[],'out':[],'op':'','a':{}}
            for a,x in fields(v):
                if a==1:n['in'].append(bytes(x).decode())
                elif a==2:n['out'].append(bytes(x).decode())
                elif a==4:n['op']=bytes(x).decode()
                elif a==5:
                    nm='';val=[]
                    for q,y in fields(x):
                        if q==1:nm=bytes(y).decode()
                        elif q==8:val+=ints(y)
                        elif q in(2,3):val=y
                        elif q==4:val=bytes(y).decode()
                        elif q==5:val=tensor(y)
                    n['a'][nm]=val
            nodes.append(n)
        elif f==5:
            nm,t=tensor(v);init[nm]=t
    return nodes,init


def pad4(x, fill=0):
    return np.concatenate([x, np.full(-len(x) % 4, fill, x.dtype)])


def stem(path):
    _, w = load(path)
    w = {k: v.astype(np.float32) for k, v in w.items() if v is not None}

    def norm(i):
        n = f'bn{i or ""}'
        mean, var = (w.get(f'{n}.running_{x}') for x in ('mean', 'var'))
        if mean is None:  # lớp 5–9 dùng chung thống kê với lớp 4–0
            mean, var = (w[f'bn{9 - i or ""}.running_{x}'] for x in ('mean', 'var'))
        a = w[f'{n}.weight'] / np.sqrt(var + 1e-3)
        return a, w[f'{n}.bias'] - mean * a

    layers = [(w[f'conv{i or ""}.weight'], w[f'conv{i or ""}.bias'], norm(i - 1) if i else None) for i in range(6)]
    layers += [(w[f'up{i}.weight'].transpose(1, 0, 2, 3), w[f'up{i}.bias'], norm(i + 4)) for i in range(1, 7)]
    layers += [(w['up7.weight'], w['up7.bias'], None)]
    out = b''
    for weight, bias, bn in layers:
        o, i, kt, kf = weight.shape
        a, b = bn or (np.ones(i, np.float32), np.zeros(i, np.float32))
        scale = np.abs(weight).reshape(o, -1).max(1)
        q = np.round(weight / scale[:, None, None, None] * 127).astype(np.int8)
        full = np.zeros((o + 3 & ~3, i + 3 & ~3, kt, kf), np.int8)
        full[:o, :i] = q
        oo, ii = full.shape[0] // 4, full.shape[1] // 4
        # [ra/4][vào/4][kt][kf][vào%4][ra%4]: mỗi điểm nhân chập là một mat4x4
        block = full.reshape(oo, 4, ii, 4, kt, kf).transpose(0, 2, 4, 5, 3, 1)
        out += b''.join(pad4(x.astype('<f4')).tobytes() for x in (a, b, scale, bias)) + block.tobytes()
    return out


if __name__ == '__main__':
    src, dst = sys.argv[1:]
    data = b''.join(stem(f'{src}/{name}.fp16.onnx') for name in ('vocals', 'accompaniment'))
    open(dst, 'wb').write(data)
    print(f'{dst}: {len(data)} byte')
