using System.Collections.Generic;
using System.Globalization;
using System.Text;
using UnityEngine;

namespace ReplayInspector.Recording
{
    /// <summary>Tiny streaming JSON writer (no reflection, safe with Unity types).</summary>
    internal sealed class JsonWriter
    {
        private readonly StringBuilder _sb = new StringBuilder(1 << 16);
        private readonly Stack<bool> _hasItems = new Stack<bool>();
        private bool _afterName;

        public override string ToString() => _sb.ToString();

        private void BeforeValue()
        {
            if (_afterName) { _afterName = false; return; }
            if (_hasItems.Count > 0)
            {
                if (_hasItems.Peek()) _sb.Append(',');
                _hasItems.Pop();
                _hasItems.Push(true);
            }
        }

        public JsonWriter BeginObject() { BeforeValue(); _sb.Append('{'); _hasItems.Push(false); return this; }
        public JsonWriter EndObject() { _hasItems.Pop(); _sb.Append('}'); return this; }
        public JsonWriter BeginArray() { BeforeValue(); _sb.Append('['); _hasItems.Push(false); return this; }
        public JsonWriter EndArray() { _hasItems.Pop(); _sb.Append(']'); return this; }

        public JsonWriter Name(string name)
        {
            BeforeValue();
            WriteString(name);
            _sb.Append(':');
            _afterName = true;
            return this;
        }

        public JsonWriter Value(string s) { BeforeValue(); if (s == null) _sb.Append("null"); else WriteString(s); return this; }
        public JsonWriter Value(bool b) { BeforeValue(); _sb.Append(b ? "true" : "false"); return this; }
        public JsonWriter Value(int i) { BeforeValue(); _sb.Append(i.ToString(CultureInfo.InvariantCulture)); return this; }
        public JsonWriter Value(long i) { BeforeValue(); _sb.Append(i.ToString(CultureInfo.InvariantCulture)); return this; }
        public JsonWriter Value(float f) { BeforeValue(); AppendFloat(f); return this; }
        public JsonWriter Null() { BeforeValue(); _sb.Append("null"); return this; }

        public JsonWriter Value(Vector3 v)
        {
            BeforeValue();
            _sb.Append('['); AppendFloat(v.x); _sb.Append(','); AppendFloat(v.y); _sb.Append(','); AppendFloat(v.z); _sb.Append(']');
            return this;
        }

        public JsonWriter Value(Quaternion q)
        {
            BeforeValue();
            _sb.Append('['); AppendFloat(q.x); _sb.Append(','); AppendFloat(q.y); _sb.Append(','); AppendFloat(q.z); _sb.Append(','); AppendFloat(q.w); _sb.Append(']');
            return this;
        }

        public JsonWriter Prop(string name, string v) => Name(name).Value(v);
        public JsonWriter Prop(string name, bool v) => Name(name).Value(v);
        public JsonWriter Prop(string name, int v) => Name(name).Value(v);
        public JsonWriter Prop(string name, float v) => Name(name).Value(v);
        public JsonWriter Prop(string name, Vector3 v) => Name(name).Value(v);
        public JsonWriter Prop(string name, Quaternion v) => Name(name).Value(v);

        private void AppendFloat(float f)
        {
            if (float.IsNaN(f) || float.IsInfinity(f)) { _sb.Append("null"); return; }
            _sb.Append(f.ToString("0.######", CultureInfo.InvariantCulture));
        }

        private void WriteString(string s)
        {
            _sb.Append('"');
            foreach (char c in s)
            {
                switch (c)
                {
                    case '"': _sb.Append("\\\""); break;
                    case '\\': _sb.Append("\\\\"); break;
                    case '\n': _sb.Append("\\n"); break;
                    case '\r': _sb.Append("\\r"); break;
                    case '\t': _sb.Append("\\t"); break;
                    default:
                        if (c < 0x20) _sb.Append("\\u").Append(((int)c).ToString("x4"));
                        else _sb.Append(c);
                        break;
                }
            }
            _sb.Append('"');
        }
    }
}
