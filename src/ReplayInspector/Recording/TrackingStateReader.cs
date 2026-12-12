using System;
using UnityEngine;
using UnityEngine.XR;
using ISTrackedDevice = UnityEngine.InputSystem.TrackedDevice;
using ISXRController = UnityEngine.InputSystem.XR.XRController;
using ISXRHMD = UnityEngine.InputSystem.XR.XRHMD;

namespace ReplayInspector.Recording
{
    /// <summary>
    /// Reads what the XR runtime says about tracking quality for head / left / right.
    /// Per device 7 bits (head = bits 0-6, left = 7-13, right = 14-20):
    ///   1 device present, 2 isTracked supported, 4 isTracked,
    ///   8 trackingState supported, 16 position valid, 32 rotation valid,
    ///   64 value came from the Input System (fallback) rather than UnityEngine.XR.InputDevices.
    /// </summary>
    internal sealed class TrackingStateReader
    {
        public const int BitsPerDevice = 7;

        private InputDevice _head, _left, _right;
        private float _nextRefresh = -1f;
        private bool _inputSystemBroken;

        public string HeadName => SafeName(_head);
        public string LeftName => SafeName(_left);
        public string RightName => SafeName(_right);

        public int Read()
        {
            float now = Time.unscaledTime;
            if (now >= _nextRefresh)
            {
                _head = InputDevices.GetDeviceAtXRNode(XRNode.Head);
                _left = InputDevices.GetDeviceAtXRNode(XRNode.LeftHand);
                _right = InputDevices.GetDeviceAtXRNode(XRNode.RightHand);
                _nextRefresh = now + 1f;
            }

            int head = ReadLegacy(_head);
            int left = ReadLegacy(_left);
            int right = ReadLegacy(_right);

            // OpenXR does not always expose these features through the legacy API: fall back to the Input System.
            if (!_inputSystemBroken && ((head & 10) == 0 || (left & 10) == 0 || (right & 10) == 0))
            {
                try
                {
                    if ((head & 10) == 0) head = ReadInputSystem(UnityEngine.InputSystem.InputSystem.GetDevice<ISXRHMD>());
                    if ((left & 10) == 0) left = ReadInputSystem(ISXRController.leftHand);
                    if ((right & 10) == 0) right = ReadInputSystem(ISXRController.rightHand);
                }
                catch (Exception ex)
                {
                    _inputSystemBroken = true;
                    Plugin.Log?.Warn($"Input System tracking state unavailable: {ex.Message}");
                }
            }

            return head | (left << BitsPerDevice) | (right << (BitsPerDevice * 2));
        }

        private static int ReadLegacy(InputDevice d)
        {
            if (!d.isValid) return 0;
            int f = 1;
            if (d.TryGetFeatureValue(CommonUsages.isTracked, out bool tracked))
            {
                f |= 2;
                if (tracked) f |= 4;
            }
            if (d.TryGetFeatureValue(CommonUsages.trackingState, out InputTrackingState state))
            {
                f |= 8;
                if ((state & InputTrackingState.Position) != 0) f |= 16;
                if ((state & InputTrackingState.Rotation) != 0) f |= 32;
            }
            return f;
        }

        private static int ReadInputSystem(ISTrackedDevice d)
        {
            if (d == null || !d.added) return 0;
            int f = 1 | 64;
            if (d.isTracked != null)
            {
                f |= 2;
                if (d.isTracked.isPressed) f |= 4;
            }
            if (d.trackingState != null)
            {
                f |= 8;
                int state = d.trackingState.ReadValue();
                if ((state & (int)InputTrackingState.Position) != 0) f |= 16;
                if ((state & (int)InputTrackingState.Rotation) != 0) f |= 32;
            }
            return f;
        }

        private static string SafeName(InputDevice d)
        {
            try { return d.isValid ? d.name : null; }
            catch { return null; }
        }
    }
}
