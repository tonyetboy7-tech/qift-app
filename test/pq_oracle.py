import sys,json,os
from cryptography.hazmat.primitives.asymmetric import mlkem, mldsa
cmd=sys.argv[1]; a=json.loads(sys.stdin.read())
h=bytes.fromhex
if cmd=='kem_keygen':
    k=mlkem.MLKEM768PrivateKey.from_seed_bytes(h(a['seed'])); print(json.dumps({'ek':k.public_key().public_bytes_raw().hex()}))
elif cmd=='kem_encaps':
    pk=mlkem.MLKEM768PublicKey.from_public_bytes(h(a['ek'])); ss,ct=pk.encapsulate(); print(json.dumps({'ss':ss.hex(),'ct':ct.hex()}))
elif cmd=='kem_decaps':
    k=mlkem.MLKEM768PrivateKey.from_seed_bytes(h(a['seed'])); print(json.dumps({'ss':k.decapsulate(h(a['ct'])).hex()}))
elif cmd=='dsa_keygen':
    k=mldsa.MLDSA65PrivateKey.from_seed_bytes(h(a['seed'])); print(json.dumps({'pk':k.public_key().public_bytes_raw().hex()}))
elif cmd=='dsa_sign':
    k=mldsa.MLDSA65PrivateKey.from_seed_bytes(h(a['seed'])); print(json.dumps({'sig':k.sign(h(a['msg'])).hex()}))
elif cmd=='dsa_verify':
    pk=mldsa.MLDSA65PublicKey.from_public_bytes(h(a['pk']))
    try: pk.verify(h(a['sig']),h(a['msg'])); print(json.dumps({'ok':True}))
    except Exception as e: print(json.dumps({'ok':False}))
