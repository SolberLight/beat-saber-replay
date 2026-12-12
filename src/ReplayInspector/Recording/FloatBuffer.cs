using System;
using System.IO;
using UnityEngine;

namespace ReplayInspector.Recording
{
    /// <summary>Append-only float32 buffer that avoids per-frame allocations.</summary>
    internal sealed class FloatBuffer
    {
        private float[] _data;

        public FloatBuffer(int initialCapacity)
        {
            _data = new float[Math.Max(16, initialCapacity)];
        }

        public int Count { get; private set; }

        public void Add(float v)
        {
            if (Count == _data.Length) Array.Resize(ref _data, _data.Length * 2);
            _data[Count++] = v;
        }

        public void Add(Vector3 v)
        {
            Add(v.x); Add(v.y); Add(v.z);
        }

        public void Add(Quaternion q)
        {
            Add(q.x); Add(q.y); Add(q.z); Add(q.w);
        }

        /// <summary>Writes the raw little-endian float32 bytes.</summary>
        public void WriteTo(Stream stream, byte[] scratch)
        {
            int floatsPerChunk = scratch.Length / 4;
            for (int i = 0; i < Count; i += floatsPerChunk)
            {
                int n = Math.Min(floatsPerChunk, Count - i);
                Buffer.BlockCopy(_data, i * 4, scratch, 0, n * 4);
                stream.Write(scratch, 0, n * 4);
            }
        }
    }
}
